// The contributor sweeps' shared half (PROVAUDIT, gates): each app's sweep
// runs every write of its document on a document whose every entity is
// machine-made, as a contributor and as a verifier, and judges what each
// write stamps here, against the row of its own table.
//
// The ledger is the server as far as stamps go: the metadata of every
// entity before the write, with each request the write sent applied in
// order. A create sets its metadata, a patch applies its ops, a split copies
// the provenance keys to the new half (every layer's preserveOnSplit lists
// them), a merge and a delete take entities away. What the server does on
// its own beyond that (the join of a merge's values) is not modelled, and
// is held by core's tests and the mirror's.
//
// The page must show the stamp the ledger holds, for every entity the write
// sent: the stamp keys (prov, provSource, provConfirmed), which say who made
// a value and whether it was checked. A probability or a detail is not
// compared.
//
// By path, not the package: this file is reached from three apps and is
// not one of them.
import { PROV, PROVENANCE_KEYS, provState } from '../../../plaid-client-js/src/provenance.js';
import { applyMetadataOps } from '../../../plaid-client-js/src/metadataOps.js';

export const C = 'contributed';
export const CONFIRMED = 'confirmed';
export const PLAIN = 'plain';
export const MACH = 'machine';
export const NONE = 'none';
export const CLEARED = 'cleared';

const STAMP_KEYS = [PROV.key, PROV.sourceKey, PROV.confirmedKey];

/** The stamp keys of `md` that hold a value. */
const stampOf = (md) =>
  Object.fromEntries(STAMP_KEYS.filter((k) => md?.[k] != null).map((k) => [k, md[k]]));

/** The provenance keys of `md` that hold a value. */
const provOnly = (md) =>
  Object.fromEntries(PROVENANCE_KEYS.filter((k) => md?.[k] != null).map((k) => [k, md[k]]));

const same = (a, b) => JSON.stringify(stampOf(a)) === JSON.stringify(stampOf(b));

/**
 * Every entity of a raw document and of `vocabularies`, by id, as `{kind,
 * metadata}`: a token's kind is its layer's id.
 */
export function entitiesOf(raw, vocabularies = {}) {
  const out = new Map();
  const spans = (sl) => {
    for (const s of sl.spans || []) out.set(s.id, { kind: 'span', metadata: s.metadata || {} });
    for (const rl of sl.relationLayers || []) {
      for (const r of rl.relations || [])
        out.set(r.id, { kind: 'relation', metadata: r.metadata || {} });
    }
  };
  for (const tl of raw?.textLayers || []) {
    for (const tokL of tl.tokenLayers || []) {
      for (const t of tokL.tokens || [])
        out.set(t.id, { kind: tokL.id, metadata: t.metadata || {} });
      for (const sl of tokL.spanLayers || []) spans(sl);
    }
  }
  for (const v of Object.values(vocabularies || {})) {
    for (const l of v.vocabLinks || [])
      out.set(l.id, { kind: 'vocabLink', metadata: l.metadata || {} });
  }
  return out;
}

/**
 * The requests a fake client recorded (plaid-client's `fakeClient`), each
 * batch opened into its operations, as `{method, kind, id, sub, body}`.
 */
export function sentOps(requests) {
  const ops = [];
  const one = (method, path, body) => {
    const [, kind, id, sub] =
      path.split('?')[0].match(/^\/api\/v1\/([a-z-]+)(?:\/([^/]+))?(?:\/([a-z-]+))?/) || [];
    if (kind) ops.push({ method, kind, id, sub, body });
  };
  for (const r of requests || []) {
    if (r.path === '/api/v1/batch')
      for (const o of r.operations || []) one(o.method, o.path, o.body);
    else one(r.method, r.path, r.body);
  }
  return ops;
}

/**
 * The server after `ops`, from `before` (entitiesOf): `{held, touched,
 * deleted, made, splitFrom, sent}`. `sent` is the metadata of each create
 * that carried no id, which the page reads back afterwards.
 */
export function ledger(before, ops) {
  const held = new Map([...before].map(([id, e]) => [id, structuredClone(e.metadata)]));
  const touched = new Set();
  const deleted = new Set();
  const made = new Set();
  const splitFrom = new Map();
  const sent = [];
  const create = (e) => {
    if (!e?.id) {
      if (e?.metadata) sent.push(e.metadata);
      return;
    }
    held.set(e.id, e.metadata || {});
    touched.add(e.id);
    made.add(e.id);
    deleted.delete(e.id);
  };
  const patch = (id, metadataOps) => {
    if (!Array.isArray(metadataOps) || !metadataOps.length) return;
    held.set(id, applyMetadataOps(held.get(id) || {}, metadataOps));
    touched.add(id);
  };
  for (const { method, id, sub, body } of ops) {
    if (method === 'POST' && !id) create(body);
    else if (method === 'POST' && id === 'bulk') (body || []).forEach(create);
    else if (method === 'PATCH' && sub === 'metadata') patch(id, body);
    else if ((method === 'PATCH' || method === 'PUT') && id === 'bulk') {
      for (const e of body || []) patch(e.id, e.metadata);
    } else if ((method === 'PATCH' || method === 'PUT') && id && !sub) patch(id, body?.metadata);
    else if (method === 'POST' && sub === 'split') {
      held.set(body.id, provOnly(held.get(id)));
      touched.add(body.id);
      made.add(body.id);
      splitFrom.set(body.id, id);
    } else if (method === 'POST' && sub === 'merge') deleted.add(body?.['other-token-id']);
    else if (method === 'DELETE' && id === 'bulk') for (const x of body || []) deleted.add(x);
    else if (method === 'DELETE' && id) deleted.add(id);
  }
  return { held, touched, deleted, made, splitFrom, sent };
}

/**
 * The server read off a stored document after the write (a stateful fake
 * server), as `ledger` gives it.
 */
export function storedLedger(before, storedEntities) {
  const held = new Map([...storedEntities].map(([id, e]) => [id, e.metadata]));
  const touched = new Set(
    [...storedEntities]
      .filter(([id, e]) => JSON.stringify(e.metadata) !== JSON.stringify(before.get(id)?.metadata))
      .map(([id]) => id),
  );
  const deleted = new Set([...before.keys()].filter((id) => !storedEntities.has(id)));
  const made = new Set([...storedEntities.keys()].filter((id) => !before.has(id)));
  return { held, touched, deleted, made, splitFrom: new Map(), sent: [] };
}

/**
 * What is wrong with one write, as a list of sentences (none when it is as
 * its row says). `before` and `page` are entitiesOf the page before and
 * after, `server` the ledger, `expected` the row's word for this role
 * (C, CONFIRMED, PLAIN, MACH, NONE or CLEARED), `writes` the ids it must stamp,
 * `substrate` the layer ids of word and sentence tokens, `me` the
 * contributor's user id, `rules` the sources of in-page machine rules whose
 * values the write makes on the side.
 */
export function judge({
  before,
  page,
  server,
  expected,
  writes = [],
  substrate = new Set(),
  me,
  rules = [],
}) {
  const { held, touched, deleted, made, splitFrom, sent } = server;
  const problems = [];
  const written = [...touched].filter((id) => id && !deleted.has(id) && page.has(id));
  for (const id of written) {
    if (!same(page.get(id).metadata, held.get(id)))
      problems.push(
        `${id}: page ${JSON.stringify(stampOf(page.get(id).metadata))}, server ${JSON.stringify(stampOf(held.get(id)))}`,
      );
  }
  for (const [id, was] of before) {
    const shown = page.get(id);
    if (shown && !touched.has(id) && !deleted.has(id) && !same(shown.metadata, was.metadata))
      problems.push(
        `${id}: the page shows ${JSON.stringify(stampOf(shown.metadata))}, and nothing was sent`,
      );
  }
  for (const id of writes) if (!written.includes(id)) problems.push(`${id}: not written`);
  const judged = [
    ...written.map((id) => ({ id, ...page.get(id) })),
    ...sent.map((metadata, i) => ({ id: `sent-${i}`, kind: 'sent', metadata })),
  ];
  for (const { id, kind, metadata: md } of judged) {
    // A word or sentence a person makes carries no mark (the reshape rule).
    if (substrate.has(kind) && made.has(id) && !splitFrom.has(id)) {
      if (Object.keys(provOnly(md)).length) problems.push(`${id}: a new ${kind} token is marked`);
      continue;
    }
    // A key of a word or sentence token (an orthography, a sentence's own
    // metadata) is no value of its own, and a write of one leaves the
    // token's mark as it was.
    if (substrate.has(kind) && !made.has(id) && same(md, before.get(id)?.metadata)) continue;
    const state = provState(md);
    // A value an in-page machine rule made on the side (a lemma read off a
    // form): the rule's own stamp, named by the row.
    if (state === 'machine' && rules.includes(md[PROV.sourceKey])) continue;
    const shown = JSON.stringify(stampOf(md));
    if (
      expected === C &&
      !(
        md[PROV.key] === 'contributed' &&
        md[PROV.sourceKey] === `user:${me}` &&
        !md[PROV.confirmedKey]
      )
    )
      problems.push(`${id}: ${shown}, not the contributor's`);
    if (expected === CONFIRMED && state !== 'verified')
      problems.push(`${id}: ${shown}, not confirmed`);
    if (expected === PLAIN && Object.keys(provOnly(md)).length)
      problems.push(`${id}: ${shown}, not a person's`);
    if (expected === MACH && state !== 'machine') problems.push(`${id}: ${shown}, not a machine's`);
    if (expected === CLEARED && Object.keys(provOnly(md)).length)
      problems.push(`${id}: ${shown} left marked by a discard`);
    if (expected === NONE && !same(md, before.get(id)?.metadata))
      problems.push(`${id}: stamped ${shown} by a write that stamps nothing`);
  }
  if ([C, CONFIRMED, MACH].includes(expected) && !judged.length) problems.push('wrote no entity');
  return problems;
}
