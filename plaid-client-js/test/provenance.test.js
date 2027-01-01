import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROV, PROV_STATES, PROV_CONFIRMED, stampInferred, confirmedInferred, stampContributed,
  PROV_STATE_KEYS, provState, provOrigin, isMachine, isProtected, needsReview, verifyOnEdit, contributeOnEdit,
  serviceSource, userSource,
  REVIEW_KEY, readReview, reviewsAnyone, projectRole, isReviewed, withReviewedUser, writerPolicy,
  DEFAULT_CONFIDENCE_THRESHOLD, readConfidenceThreshold, machineProb, isDoubtful,
  VALUE_PROBS_KEY, FORM_PROBS_KEY, readValueProbs, sameStoredValue,
  provenanceOf, survivingProvenance, survivorPatch, retypedSegmentStamps,
} from '../src/provenance.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeMetadata } from '../src/metadataOps.js';

const CONTRIBUTED = { prov: 'contributed', provSource: 'user:ann@x.com' };

test('stampInferred produces the machine-unverified fragment', () => {
  assert.deepEqual(stampInferred('service:stanza-parser'),
    { prov: 'inferred', provSource: 'service:stanza-parser' });
});

test('confirmedInferred produces the born-verified fragment', () => {
  assert.deepEqual(confirmedInferred('flex-import'),
    { prov: 'inferred', provSource: 'flex-import', provConfirmed: true });
});

test('prediction extras ride along only when given', () => {
  assert.deepEqual(
    stampInferred('service:p', { prob: 0.84, detail: { deprelProbs: { det: 0.84, nsubj: 0.1 } } }),
    { prov: 'inferred', provSource: 'service:p', provProb: 0.84,
      provDetail: { deprelProbs: { det: 0.84, nsubj: 0.1 } } });
  assert.deepEqual(stampInferred('service:p', { prob: 0 }),
    { prov: 'inferred', provSource: 'service:p', provProb: 0 });
  assert.deepEqual(stampInferred('service:p', {}),
    { prov: 'inferred', provSource: 'service:p' });
  // An empty detail is no detail, as in the Python client (HUNT-recent 20).
  assert.deepEqual(stampInferred('service:p', { detail: {} }),
    { prov: 'inferred', provSource: 'service:p' });
  assert.deepEqual(
    confirmedInferred('flex-import', { detail: { model: 'flex' } }),
    { prov: 'inferred', provSource: 'flex-import', provConfirmed: true,
      provDetail: { model: 'flex' } });
});

test('prediction extras do not change state classification', () => {
  assert.equal(provState(stampInferred('x', { prob: 0.5 })), PROV_STATES.MACHINE);
  assert.equal(isProtected(stampInferred('x', { prob: 0.5 })), false);
});

test('provState classifies the four states', () => {
  assert.equal(provState({ prov: 'inferred', provSource: 'x' }), PROV_STATES.MACHINE);
  assert.equal(provState({ prov: 'inferred', provSource: 'x', provConfirmed: true }), PROV_STATES.VERIFIED);
  assert.equal(provState(CONTRIBUTED), PROV_STATES.CONTRIBUTED);
  assert.equal(provState({ ...CONTRIBUTED, provConfirmed: true }), PROV_STATES.VERIFIED);
  assert.equal(provState({ somethingElse: 1 }), PROV_STATES.HUMAN);
});

test('stampContributed and userSource', () => {
  assert.deepEqual(stampContributed('ann@x.com'), CONTRIBUTED);
  assert.equal(userSource('ann@x.com'), 'user:ann@x.com');
});

test('provOrigin survives confirmation; provState does not keep it', () => {
  assert.equal(provOrigin(null), null);
  assert.equal(provOrigin({}), null);
  assert.equal(provOrigin(stampInferred('x')), PROV.INFERRED);
  assert.equal(provOrigin(confirmedInferred('x')), PROV.INFERRED);
  assert.equal(provOrigin(CONTRIBUTED), PROV.CONTRIBUTED);
  assert.equal(provOrigin({ ...CONTRIBUTED, provConfirmed: true }), PROV.CONTRIBUTED);
});

test('needsReview is machine or contributed, unconfirmed', () => {
  assert.equal(needsReview(null), false);
  assert.equal(needsReview(stampInferred('x')), true);
  assert.equal(needsReview(CONTRIBUTED), true);
  assert.equal(needsReview(confirmedInferred('x')), false);
  assert.equal(needsReview({ ...CONTRIBUTED, provConfirmed: true }), false);
});

test('absent/empty metadata is human', () => {
  assert.equal(provState(undefined), PROV_STATES.HUMAN);
  assert.equal(provState(null), PROV_STATES.HUMAN);
  assert.equal(provState({}), PROV_STATES.HUMAN);
});

test('an unknown prov value reads as machine, not as human', () => {
  assert.equal(provState({ prov: 'some-future-vocab', provSource: 'x' }), PROV_STATES.MACHINE);
});

test('isProtected: human, contributed and verified are protected, machine is not', () => {
  assert.equal(isProtected(null), true);
  assert.equal(isProtected({ prov: 'inferred' }), false);
  assert.equal(isProtected({ prov: 'inferred', provConfirmed: true }), true);
  assert.equal(isProtected(CONTRIBUTED), true);
});

test('isMachine is the complement of isProtected', () => {
  for (const m of [null, {}, { prov: 'inferred' }, { prov: 'inferred', provConfirmed: true }, CONTRIBUTED]) {
    assert.equal(isMachine(m), !isProtected(m));
  }
  assert.equal(isMachine({ prov: 'inferred', provSource: 'x' }), true);
  assert.equal(isMachine(CONTRIBUTED), false);
});

test('PROV_CONFIRMED is the verifying fragment and is frozen', () => {
  assert.deepEqual(PROV_CONFIRMED, { provConfirmed: true });
  assert.ok(Object.isFrozen(PROV_CONFIRMED));
  assert.equal(provState({ ...stampInferred('x'), ...PROV_CONFIRMED }), PROV_STATES.VERIFIED);
});

test('verifyOnEdit stamps only material that needs review', () => {
  assert.equal(verifyOnEdit({ prov: 'inferred', provSource: 'x' }), PROV_CONFIRMED);
  assert.deepEqual(verifyOnEdit({ prov: 'inferred', provSource: 'x' }),
    { [PROV.confirmedKey]: true });
  assert.equal(verifyOnEdit(CONTRIBUTED), PROV_CONFIRMED);
  assert.equal(verifyOnEdit(undefined), null);
  assert.equal(verifyOnEdit({ prov: 'inferred', provConfirmed: true }), null);
  assert.equal(verifyOnEdit({ ...CONTRIBUTED, provConfirmed: true }), null);
});

test('contributeOnEdit marks anything contributed and drops the confirmation', () => {
  const frag = contributeOnEdit(confirmedInferred('service:x'), 'ann@x.com');
  assert.deepEqual(frag, { ...CONTRIBUTED, provConfirmed: null });
  // Applied as a patch (null deletes), a verified machine span becomes contributed and
  // keeps the prediction extras as history.
  const before = confirmedInferred('service:x', { prob: 0.8, detail: { value: 'PL' } });
  const after = mergeMetadata(before, frag);
  assert.deepEqual(after, { ...CONTRIBUTED, provProb: 0.8, provDetail: { value: 'PL' } });
  assert.equal(provState(after), PROV_STATES.CONTRIBUTED);
  // The same on a verifier's own (human) value.
  assert.equal(provState(mergeMetadata(null, frag)), PROV_STATES.CONTRIBUTED);
});

test('mergeMetadata deletes null-valued keys and leaves the input alone', () => {
  const m = { a: 1, b: 2 };
  assert.deepEqual(mergeMetadata(m, { a: null, c: 3 }), { b: 2, c: 3 });
  assert.deepEqual(m, { a: 1, b: 2 });
  assert.deepEqual(mergeMetadata(null, null), {});
});

test('serviceSource builds the canonical producer id', () => {
  assert.equal(serviceSource('tok:nltk-punkt-tokenizer'), 'service:tok:nltk-punkt-tokenizer');
});

// ---- review norm + writer policy ----

const PROJECT = (review) => ({
  id: 'p', maintainers: ['lead@x.com'], writers: ['ann@x.com'], readers: ['bob@x.com'],
  config: review ? { plaid: { [REVIEW_KEY]: review } } : {},
});

test('readReview normalizes absent, partial and junk lists', () => {
  assert.deepEqual(readReview(undefined), { users: [], roles: [] });
  assert.deepEqual(readReview({ plaid: {} }), { users: [], roles: [] });
  assert.deepEqual(readReview({ plaid: { review: { users: ['a', 3, null] } } }), { users: ['a'], roles: [] });
  assert.deepEqual(readReview({ plaid: { review: { roles: ['writer'], users: 'x' } } }), { users: [], roles: ['writer'] });
});

test('reviewsAnyone is true when a person or a role is named', () => {
  assert.equal(reviewsAnyone(undefined), false);
  assert.equal(reviewsAnyone({ plaid: { review: { users: [], roles: [] } } }), false);
  assert.equal(reviewsAnyone({ plaid: { review: { users: [3, null] } } }), false);
  assert.equal(reviewsAnyone({ plaid: { review: { users: ['a'] } } }), true);
  assert.equal(reviewsAnyone({ plaid: { review: { roles: ['writer'] } } }), true);
});

test('projectRole reads the ACL lists; an implicit admin is a maintainer', () => {
  const p = PROJECT(null);
  assert.equal(projectRole(p, 'lead@x.com'), 'maintainer');
  assert.equal(projectRole(p, 'ann@x.com'), 'writer');
  assert.equal(projectRole(p, 'bob@x.com'), 'reader');
  assert.equal(projectRole(p, 'root@x.com'), null);
  assert.equal(projectRole(p, 'root@x.com', { isAdmin: true }), 'maintainer');
  assert.equal(projectRole(p, 'ann@x.com', { isAdmin: true }), 'writer');
});

test('isReviewed: named people, or whole roles, whatever the ACL says', () => {
  assert.equal(isReviewed(PROJECT(null), 'ann@x.com'), false);
  assert.equal(isReviewed(PROJECT({ users: ['ann@x.com'] }), 'ann@x.com'), true);
  assert.equal(isReviewed(PROJECT({ users: ['ann@x.com'] }), 'lead@x.com'), false);
  // a maintainer can be reviewed, and a writer need not be
  assert.equal(isReviewed(PROJECT({ users: ['lead@x.com'] }), 'lead@x.com'), true);
  assert.equal(isReviewed(PROJECT({ roles: ['writer'] }), 'ann@x.com'), true);
  assert.equal(isReviewed(PROJECT({ roles: ['writer'] }), 'lead@x.com'), false);
  assert.equal(isReviewed(PROJECT({ roles: ['maintainer'] }), 'root@x.com', { isAdmin: true }), true);
  assert.equal(isReviewed(null, 'ann@x.com'), false);
  assert.equal(isReviewed(PROJECT({ users: ['ann@x.com'] }), null), false);
});

test('withReviewedUser edits users only and is pure', () => {
  const r = { users: ['ann@x.com'], roles: ['writer'] };
  assert.deepEqual(withReviewedUser(r, 'bob@x.com', true), { users: ['ann@x.com', 'bob@x.com'], roles: ['writer'] });
  assert.deepEqual(withReviewedUser(r, 'ann@x.com', false), { users: [], roles: ['writer'] });
  assert.deepEqual(withReviewedUser(r, 'ann@x.com', true), { users: ['ann@x.com'], roles: ['writer'] });
  assert.deepEqual(withReviewedUser(undefined, 'ann@x.com', true), { users: ['ann@x.com'], roles: [] });
  assert.deepEqual(r, { users: ['ann@x.com'], roles: ['writer'] });
});

test('writerPolicy for a verifier: plain writes, confirms what needs review', () => {
  const w = writerPolicy(null);
  assert.equal(w.isContributor, false);
  assert.equal(w.createStamp, null);
  assert.equal(w.editStamp(null), null);
  assert.deepEqual(w.editStamp(stampInferred('x')), PROV_CONFIRMED);
  assert.deepEqual(w.editStamp(CONTRIBUTED), PROV_CONFIRMED);
  assert.deepEqual(w.confirmStamp(CONTRIBUTED), PROV_CONFIRMED);
  assert.equal(w.confirmStamp(confirmedInferred('x')), null);
  assert.equal(w.reviewable(CONTRIBUTED), true);
  assert.equal(w.reviewableState('contributed'), true);
  assert.deepEqual(w.adoptStamp('gloss:precedent', { value: 'cat' }),
    { prov: 'inferred', provSource: 'gloss:precedent', provConfirmed: true, provDetail: { value: 'cat' } });
});

test('writerPolicy for a contributor: everything contributed, reviews machine only', () => {
  const w = writerPolicy('ann@x.com');
  assert.equal(w.isContributor, true);
  assert.deepEqual(w.createStamp, CONTRIBUTED);
  assert.deepEqual(w.editStamp(null), { ...CONTRIBUTED, provConfirmed: null });
  assert.deepEqual(w.editStamp(confirmedInferred('x')), { ...CONTRIBUTED, provConfirmed: null });
  assert.deepEqual(w.confirmStamp(stampInferred('x')), { ...CONTRIBUTED, provConfirmed: null });
  assert.equal(w.confirmStamp(CONTRIBUTED), null);
  assert.equal(w.confirmStamp(null), null);
  assert.equal(w.reviewable(stampInferred('x')), true);
  assert.equal(w.reviewable(CONTRIBUTED), false);
  assert.equal(w.reviewableState('contributed'), false);
  assert.deepEqual(w.adoptStamp('gloss:precedent', { value: 'cat' }),
    { ...CONTRIBUTED, provDetail: { value: 'cat', guess: 'gloss:precedent' } });
});

// The owner's ruling of 2026-12-07: a verifier who changes a value makes the
// entity theirs, every provenance key gone. The table is shared with the
// Python client (tests/test_provenance.py), which must give the same
// fragment for every row.
const stampCases = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'value-edit-stamps.json'), 'utf8'),
);

test('valueEditStamp gives every fragment of the shared table', () => {
  for (const c of stampCases) {
    assert.deepEqual(writerPolicy(c.contributor).valueEditStamp(c.metadata, c.opts), c.want, c.why);
  }
});

test('a verifier\'s change merged over machine metadata leaves a plain entity', () => {
  const machine = { ...stampInferred('service:x', { prob: 0.8, detail: { value: 'cat' } }), note: 'x' };
  const after = mergeMetadata(machine, writerPolicy(null).valueEditStamp(machine, { value: 'dog' }));
  assert.deepEqual(after, { note: 'x' });
  assert.equal(provState(after), PROV_STATES.HUMAN);
});

test('valueEditStamp: a contributor\'s typed change drops provProb, a pick writes its own, a re-type keeps it', () => {
  const c = writerPolicy('ann@x.com');
  const machine = stampInferred('service:x', { prob: 0.8, detail: { value: 'cat' } });
  assert.deepEqual(c.valueEditStamp(machine), { ...CONTRIBUTED, provConfirmed: null, provProb: null });
  assert.deepEqual(c.valueEditStamp(machine, { prob: 0.15 }),
    { ...CONTRIBUTED, provConfirmed: null, provProb: 0.15 });
  assert.deepEqual(c.valueEditStamp(machine, { changes: false, prob: 0.15 }),
    { ...CONTRIBUTED, provConfirmed: null });
  // provDetail stays: the fragment never names it.
  assert.equal('provDetail' in c.valueEditStamp(machine), false);
  const v = writerPolicy(null);
  assert.deepEqual(v.valueEditStamp(machine, { changes: false }), PROV_CONFIRMED);
  assert.equal(v.valueEditStamp(null), null);
});

// The fragment a confirm writes, read without an entity, is confirmStamp of
// anything reviewable. Mirrored row for row in test_provenance.py.
test('confirmFragment is what confirmStamp merges over anything reviewable', () => {
  const v = writerPolicy(null);
  assert.deepEqual(v.confirmFragment(), PROV_CONFIRMED);
  assert.deepEqual(v.confirmFragment(), v.confirmStamp(stampInferred('x')));
  assert.deepEqual(v.confirmFragment(), v.confirmStamp(CONTRIBUTED));
  const c = writerPolicy('ann@x.com');
  assert.deepEqual(c.confirmFragment(), { ...CONTRIBUTED, provConfirmed: null });
  assert.deepEqual(c.confirmFragment(), c.confirmStamp(stampInferred('x')));
});

// R5 and REV-PROV-3: provProb is the producer's probability for the value now
// held, however it was entered, read from the entity's own distribution.
// Mirrored row for row in test_provenance.py.
test('valueEditStamp reads the producer\'s probability for the new value from provDetail', () => {
  const c = writerPolicy('ann@x.com');
  const machine = stampInferred('service:x', {
    prob: 0.6,
    detail: { value: 'NOUN', valueProbs: { NOUN: 0.6, PROPN: 0.3, X: 2, '': 0.1 }, formProbs: { kat: 0.7 } },
  });
  const stamp = (p) => ({ ...CONTRIBUTED, provConfirmed: null, provProb: p });
  assert.deepEqual(c.valueEditStamp(machine, { value: 'PROPN' }), stamp(0.3));
  assert.deepEqual(c.valueEditStamp(machine, { value: 'VERB' }), stamp(null));
  assert.deepEqual(c.valueEditStamp(machine, { value: 'X' }), stamp(null));
  assert.deepEqual(c.valueEditStamp(machine, { value: 'constructor' }), stamp(null));
  assert.deepEqual(c.valueEditStamp(machine, { value: 'PROPN', prob: 0.25 }), stamp(0.25));
  assert.deepEqual(c.valueEditStamp(machine, { value: 'kat', probsKey: FORM_PROBS_KEY }), stamp(0.7));
  assert.deepEqual(c.valueEditStamp(machine, { value: 'PROPN', probsKey: FORM_PROBS_KEY }), stamp(null));
  // A verified value the producer weighed at 0 still says so.
  const verified = { ...stampInferred('service:x', { detail: { valueProbs: { a: 0 } } }), provConfirmed: true };
  assert.deepEqual(c.valueEditStamp(verified, { value: 'a' }), stamp(0));
});

test('readValueProbs keeps only the probabilities, under the key asked for', () => {
  const md = { provDetail: { valueProbs: { a: 0.5, b: 2, c: 'x', d: NaN, '': 0.2, e: 0 }, formProbs: { f: 1 } } };
  assert.deepEqual(readValueProbs(md), { a: 0.5, e: 0 });
  assert.deepEqual(readValueProbs(md, VALUE_PROBS_KEY), { a: 0.5, e: 0 });
  assert.deepEqual(readValueProbs(md, FORM_PROBS_KEY), { f: 1 });
  for (const bad of [null, undefined, {}, { provDetail: null }, { provDetail: { valueProbs: [0.5] } },
    { provDetail: { valueProbs: { a: 3 } } }, { provDetail: { valueProbs: 'x' } }])
    assert.equal(readValueProbs(bad), null);
});

// REV-PROV-5: provProb is a probability, in [0, 1], and both clients take
// nothing else as one. Mirrored row for row in test_provenance.py.
const ODD_PROBS = [2, -1, 1.0001, NaN, Infinity, -Infinity, '0.5', true, false, {}, [0.5]];

test('valueEditStamp takes only a probability in [0, 1] as a pick\'s prob', () => {
  const c = writerPolicy('ann@x.com');
  const machine = stampInferred('service:x', { prob: 0.8 });
  const stamp = (p) => ({ ...CONTRIBUTED, provConfirmed: null, provProb: p });
  for (const prob of ODD_PROBS)
    assert.deepEqual(c.valueEditStamp(machine, { prob }), stamp(null), String(prob));
  assert.deepEqual(c.valueEditStamp(machine, { prob: 0 }), stamp(0));
  assert.deepEqual(c.valueEditStamp(machine, { prob: 1 }), stamp(1));
  assert.deepEqual(c.valueEditStamp({ prov: 'inferred', provSource: 'x', provConfirmed: true }, { prob: 2 }),
    { ...CONTRIBUTED, provConfirmed: null });
});

test('a machine stamp carries provProb only when it is a probability in [0, 1]', () => {
  for (const prob of ODD_PROBS) {
    assert.deepEqual(stampInferred('service:p', { prob }), { prov: 'inferred', provSource: 'service:p' },
      String(prob));
    assert.deepEqual(confirmedInferred('service:p', { prob }),
      { prov: 'inferred', provSource: 'service:p', provConfirmed: true }, String(prob));
  }
  assert.deepEqual(stampInferred('service:p', { prob: 1 }),
    { prov: 'inferred', provSource: 'service:p', provProb: 1 });
});

test('repointStamp: a moved head makes the relation the writer\'s own', () => {
  const machine = confirmedInferred('service:stanza', { prob: 0.9, detail: { value: 'obl' } });
  assert.deepEqual(writerPolicy(null).repointStamp(machine),
    { prov: null, provSource: null, provConfirmed: null, provProb: null, provDetail: null });
  assert.equal(writerPolicy(null).repointStamp(null), null);
  assert.equal(writerPolicy(null).repointStamp({ note: 'x' }), null);
  assert.deepEqual(writerPolicy('ann@x.com').repointStamp(machine),
    { ...CONTRIBUTED, provConfirmed: null, provProb: null, provDetail: null });
  assert.deepEqual(writerPolicy('ann@x.com').repointStamp(null), CONTRIBUTED);
  assert.deepEqual(mergeMetadata({ ...machine, note: 'x' }, writerPolicy(null).repointStamp(machine)),
    { note: 'x' });
});

test('readConfidenceThreshold takes a number in [0, 1] and falls back to the default', () => {
  assert.equal(readConfidenceThreshold(undefined), DEFAULT_CONFIDENCE_THRESHOLD);
  assert.equal(readConfidenceThreshold({ plaid: { confidence: { threshold: 0.3 } } }), 0.3);
  assert.equal(readConfidenceThreshold({ plaid: { confidence: { threshold: 0 } } }), 0);
  assert.equal(readConfidenceThreshold({ plaid: { confidence: { threshold: 1.5 } } }), DEFAULT_CONFIDENCE_THRESHOLD);
  assert.equal(readConfidenceThreshold({ plaid: { confidence: { threshold: '0.3' } } }), DEFAULT_CONFIDENCE_THRESHOLD);
});

test('machineProb and isDoubtful read only unreviewed machine values', () => {
  const machine = { ...stampInferred('service:x', { prob: 0.38 }) };
  assert.equal(machineProb(machine), 0.38);
  assert.equal(isDoubtful(machine, 0.5), true);
  assert.equal(isDoubtful(machine, 0.3), false);
  assert.equal(isDoubtful({ ...machine, provProb: 0.5 }, 0.5), false);
  // Confirmed or contributed: the number described the prediction, not the value now.
  assert.equal(machineProb({ ...machine, provConfirmed: true }), null);
  assert.equal(isDoubtful({ ...machine, prov: 'contributed' }, 0.5), false);
  assert.equal(machineProb({}), null);
  assert.equal(machineProb(stampInferred('service:x')), null);
  assert.equal(machineProb({ ...machine, provProb: NaN }), null);
});

// The same cases as plaid-client-py's test_same_stored_value. Core composes
// what it stores (NFC), so a value typed decomposed is the value held, and a
// caller passes `changes: !sameStoredValue(held, typed)`.
test('sameStoredValue: the same value in another Unicode form is the same', () => {
  const nfc = 'caf' + String.fromCodePoint(0xe9);
  const nfd = 'cafe' + String.fromCodePoint(0x301);
  assert.notEqual(nfc, nfd);
  assert.equal(sameStoredValue(nfc, nfd), true);
  assert.equal(sameStoredValue(nfd, nfd), true);
  assert.equal(sameStoredValue(nfc, 'cafe'), false);
  assert.equal(sameStoredValue('NOUN', 'NOUN'), true);
  assert.equal(sameStoredValue('NOUN', 'noun'), false);
  assert.equal(sameStoredValue(null, null), true);
  assert.equal(sameStoredValue(null, ''), false);
  assert.equal(sameStoredValue(null, nfc), false);
  // What the policy then gives a verifier's NFD re-entry of a machine value:
  // a confirmation, not a clearing.
  const M = { prov: 'inferred', provSource: 'service:x', provProb: 0.7 };
  assert.deepEqual(
    writerPolicy(null).valueEditStamp(M, { changes: !sameStoredValue(nfc, nfd), value: nfd }),
    { provConfirmed: true },
  );
});

// Word and sentence tokens a person makes, splits or merges carry no mark,
// and a marked one is stamped by the writer's edit stamp. The table is shared
// with the Python client (tests/test_provenance.py).
const reshapeCases = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'reshape-stamps.json'), 'utf8'),
);

test('reshapeStamp and survivorPatch give every row of the shared table', () => {
  for (const c of reshapeCases) {
    const policy = writerPolicy(c.contributor);
    assert.deepEqual(policy.reshapeStamp(c.own), c.stamp, c.why);
    const patch = survivorPatch(c.own, survivingProvenance(c.inputs), policy.reshapeStamp);
    assert.deepEqual(patch, c.patch, c.why);
  }
});

const segmentCases = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'segment-stamps.json'), 'utf8'),
);

test('retypedSegmentStamps gives every row of the shared table', () => {
  for (const c of segmentCases) {
    const stamp = (md) => writerPolicy(c.contributor).valueEditStamp(md);
    assert.deepEqual(retypedSegmentStamps(c.segments, c.ranges, stamp), c.out, c.why);
  }
});

test('provenanceOf keeps only the provenance keys', () => {
  assert.deepEqual(provenanceOf({ prov: 'inferred', form: 'ka', provProb: 0.5 }), { prov: 'inferred', provProb: 0.5 });
  assert.deepEqual(provenanceOf(null), {});
});

test('PROV_STATE_KEYS are all provState reads', () => {
  for (const md of [
    null, CONTRIBUTED, { ...CONTRIBUTED, provConfirmed: true }, stampInferred('service:p', { prob: 0.5 }),
    confirmedInferred('service:p'), { provConfirmed: true },
  ]) {
    const kept = Object.fromEntries(PROV_STATE_KEYS.map((k) => [k, md?.[k] ?? null]));
    assert.equal(provState(kept), provState(md), JSON.stringify(md));
  }
});
