// Run a rewriting system over a project: find the documents whose sentences
// a rule could match (the server search, uncapped, by document), load each
// one, rewrite every sentence locally (engine.js), and turn the differences
// into preview rows (diff.js). Applying the selected rows writes each
// document's changes in one atomic batch where it can (see applyToDocument),
// all under ONE client operation, so the History drawer shows a single
// revertable entry per document.
//
// The server search is only discovery: the local matcher decides what a
// sentence matches after every application, and a rule whose pattern the
// query language cannot express visits every document instead.

import { metadataOps, uuidv7, MAX_BATCH_OPS } from '@larc-iu/plaid-client';
import { ConlluDocument } from '../../domain/ConlluDocument.js';
import { GrewRuntimeError, GrewUnsupportedError } from '../errors.js';
import { graphFromSentence } from './graph.js';
import { checkStrats, rewriteSentence } from './engine.js';
import { discoveryQueries } from './discovery.js';
import { diffGraphs } from './diff.js';
import { checkRule } from './match.js';
import { checkCommands } from './commands.js';
import { bareLabel } from '../edgeLabel.js';
import { t } from '../../../../plaid-ui/src/lib/i18n.js';
import { makeValidators } from '../../utils/udVocabMode.js';
import { featureRefusal, spaceRefusal } from '../../utils/feats.js';
import { atVersion } from '../../../../plaid-ui/src/domain/atVersion.js';
import { isUnknownOutcome } from '../../../../plaid-client-js/src/http.js';

// Document GETs in flight at once. Measured on a 1172-document project: four
// in flight load about three times faster than one at a time, and eight or
// sixteen gain nothing more (the server is the ceiling), so four it is.
const LOAD_CONCURRENCY = 4;

// Document ids with at least one server-side match for any rule, busiest
// first, or null when some rule has to be matched everywhere. Without the
// server's limits (an /info that failed) a rule is sent as it is, and a query
// the server refuses (400) or gives up on (422, its time limit) is matched
// everywhere too.
async function findDocs(client, grs, layerInfo, projectId) {
  const counts = new Map();
  const limits = await client.server.limits().catch(() => undefined);
  for (const rule of grs.rules) {
    let queries;
    try {
      queries = discoveryQueries(rule, layerInfo, { projectId, limits });
    } catch (e) {
      if (e instanceof GrewUnsupportedError) return null;
      throw e;
    }
    if (!queries) return null;
    for (const { where } of queries) {
      let r;
      try {
        r = await client.query({
          where: [...where, ['token', '?S', { doc: { var: '?d' } }]],
          return: { group: ['?d'], aggregates: [['count']] },
          scope: { projectIds: [projectId] },
        });
      } catch (e) {
        if (e?.status === 400 || e?.status === 422) return null;
        throw e;
      }
      for (const [docId, n] of r?.results || []) {
        counts.set(String(docId), (counts.get(String(docId)) || 0) + n);
      }
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

// Preview rows for `grs` over the project. Each row is one sentence with at
// least one rule application: { id, docId, docName, text, applications,
// changes, error, writes, loss, nodes }, where `loss` counts what the words
// it deletes take on the text's other layers ({ annotations, links }). `docs` maps document id to the
// loaded ConlluDocument (the apply step writes as its `writer`).
export async function planRewrite(client, options, onProgress) {
  // A preview stopped by an error loads no more documents and reports nothing.
  let over = false;
  try {
    return await plan(
      client,
      options,
      (text) => over || onProgress?.(text),
      () => over,
    );
  } finally {
    over = true;
  }
}

async function plan(client, { project, user, layerInfo, grs }, onProgress, isOver) {
  const projectId = project.id;
  const validators = makeValidators(layerInfo);
  grs.rules.forEach(checkRule);
  grs.rules.forEach(checkCommands);
  checkStrats(grs);
  let docIds = await findDocs(client, grs, layerInfo, projectId);
  if (docIds === null) {
    const all = await client.projects.listDocuments(projectId);
    docIds = (all || []).map((d) => d.id);
  }
  const docs = new Map();
  const rows = [];
  let loaded = 0;
  onProgress(t('Loading document 1 of {total, number}…', { total: docIds.length }));
  const loading = mapPool(docIds, LOAD_CONCURRENCY, isOver, async (docId) => {
    const doc = await ConlluDocument.load(client, { projectId, documentId: docId, project, user });
    loaded += 1;
    if (loaded < docIds.length)
      onProgress(
        t('Loading document {i, number} of {total, number}…', {
          i: loaded + 1,
          total: docIds.length,
        }),
      );
    return doc;
  });
  // Rewrite each document as soon as it arrives, in discovery order.
  for (let i = 0; i < docIds.length; i++) {
    const docId = docIds[i];
    const doc = await loading[i];
    docs.set(docId, doc);
    const docName = doc.name || docId;
    doc.sentences.forEach((row, sentenceIndex) => {
      const before = graphFromSentence(row);
      const base = { id: row.id, docId, docName, sentenceIndex, text: row.text };
      try {
        const { graph: after, applications } = rewriteSentence(grs, before);
        if (!applications.length) return;
        // A CLOSED vocabulary refuses the row rather than the run: the rest of
        // the corpus still rewrites, and the preview says which sentence and
        // why. The server would refuse the whole document's batch for it.
        const refusal = offVocabulary(before, after, validators);
        if (refusal) {
          rows.push({
            ...base,
            applications: 0,
            changes: [],
            writes: null,
            nodes: before.nodes,
            error: refusal,
          });
          return;
        }
        const { changes, writes, errors, loss } = diffGraphs(before, after, doc.layerInfo);
        if (errors.length) {
          rows.push({
            ...base,
            applications: 0,
            changes: [],
            writes: null,
            nodes: before.nodes,
            error: errors.join(' '),
          });
          return;
        }
        // A rule can apply and leave nothing to do: an `E:` edge the tree
        // already gives the enhanced graph is one. That is not a change. A
        // write with no line of its own (a stale suppressor swept up) still
        // makes a row, since dropping the row would drop the write.
        const idle =
          !changes.length &&
          !writes.main.length &&
          !writes.tokens.length &&
          !writes.lemmaCreates.length;
        if (idle) return;
        rows.push({
          ...base,
          applications: applications.length,
          changes,
          writes,
          loss,
          nodes: before.nodes,
          error: null,
        });
      } catch (e) {
        if (!(e instanceof GrewRuntimeError)) throw e;
        rows.push({
          ...base,
          applications: 0,
          changes: [],
          writes: null,
          nodes: before.nodes,
          error: e.message,
        });
      }
    });
  }
  onProgress('');
  return { rows, docs, documentsVisited: docIds.length };
}

// The first value THIS RULE WRITES that a closed vocabulary refuses, or that
// CoNLL-U cannot spell, as the message the preview shows on that row, or null
// when everything it writes is legal. Reports ONE: a rule that produces an illegal tag usually produces it
// everywhere, and a row listing forty of them says nothing the first does not.
//
// Only what changed. Walking the whole rewritten sentence meant that one
// parser-written off-list value anywhere in it blocked a rule that never
// touched that column, which is neither what the rule did nor something the
// annotator can fix from the preview.
function offVocabulary(before, after, validators) {
  for (const id of after.order) {
    const node = after.nodes.get(id);
    if (!node || node.deleted || node.anchor) continue;
    const was = before.nodes?.get(id) || null;
    for (const [col, check] of [
      ['upos', validators.upos],
      ['xpos', validators.xpos],
    ]) {
      if (node[col] == null || (was && was[col] === node[col])) continue;
      const refusal = spaceRefusal(col, node[col]) || check(node[col]);
      if (refusal) return t('{form}: {reason}', { form: node.form, reason: refusal });
    }
    // `feats` is a Map on a real node, so iterate rather than mapping it.
    const had = new Set();
    for (const [k, v] of was?.feats || []) had.add(`${k}=${v}`);
    for (const [key, value] of node.feats || []) {
      const pair = `${key}=${value}`;
      if (had.has(pair)) continue;
      // A pair the FEATS column cannot spell, under any list (utils/feats.js).
      const refusal = featureRefusal(pair) || validators.feats(pair);
      if (refusal) return t('{form}: {reason}', { form: node.form, reason: refusal });
    }
  }
  // `edges` is a Map keyed by relation id.
  for (const [id, edge] of after.edges?.entries() || []) {
    if (edge.label == null || before.edges?.get(id)?.label === edge.label) continue;
    const bare = bareLabel(edge.label);
    const refusal = spaceRefusal('deprel', bare) || validators.deprel(bare);
    if (refusal) return refusal;
  }
  return null;
}

// `fn` over `items` with at most `limit` in flight; one promise per item, in
// order, so a consumer can await them as they come. None is begun once
// `isOver` answers yes.
function mapPool(items, limit, isOver, fn) {
  const results = [];
  let next = 0;
  const resolvers = items.map(
    () =>
      new Promise((resolve, reject) => {
        results.push({ resolve, reject });
      }),
  );
  const worker = async () => {
    while (next < items.length && !isOver()) {
      const i = next++;
      try {
        results[i].resolve(await fn(items[i]));
      } catch (e) {
        results[i].reject(e);
      }
    }
  };
  for (let k = 0; k < Math.min(limit, items.length); k++) worker();
  return resolvers;
}

// Apply the selected rows, document by document, under one operation. Each
// document is written at the version the preview loaded (atVersion), not the
// one the client learned since: a document someone changed since then is
// refused by the server (409) before anything in it is touched. The run
// stops at the first document that fails; the ones before it stay applied.
// Returns { docsChanged, sentencesChanged, failed }, where `failed` is
// { docId, docName, status, message, partial, unsure } or null. `partial` is
// true when some of that document's writes landed and could not be taken back,
// and `unsure` when the outcome is unknown (no answer, or a 502 or 504 from a
// proxy), so it may have landed.
export async function applyRewrite(client, { rows, docs, label }, onProgress) {
  const byDoc = new Map();
  for (const r of rows) {
    if (!r.writes) continue;
    if (!byDoc.has(r.docId)) byDoc.set(r.docId, []);
    byDoc.get(r.docId).push(r);
  }
  const out = { docsChanged: 0, sentencesChanged: 0, failed: null };
  let done = 0;
  await client.withOperation(
    label,
    async () => {
      for (const [docId, docRows] of byDoc) {
        onProgress?.(
          t('Applying to document {i, number} of {total, number}…', {
            i: done + 1,
            total: byDoc.size,
          }),
        );
        const doc = docs.get(docId);
        try {
          await atVersion(client, docId, doc.raw?.version, () =>
            applyToDocument(client, docId, doc, docRows),
          );
        } catch (e) {
          out.failed = {
            docId,
            docName: docRows[0].docName,
            status: e?.status ?? null,
            message: e?.message || String(e),
            partial: Boolean(e?.partial),
            unsure: Boolean(e?.unsure),
          };
          break;
        }
        done += 1;
        out.docsChanged += 1;
        out.sentencesChanged += docRows.length;
      }
    },
    { kind: 'bulk-edit', ref: 'action:grew-rewrite' },
  );
  onProgress?.('');
  return out;
}

// The toast after an apply. `reason` turns the failure into a sentence, and
// its own full stop is dropped so the sentence can end here.
export function applySummary(out, reason) {
  const applied = { n: out.sentencesChanged, docs: out.docsChanged };
  if (!out.failed) {
    return t(
      'Changed {n, plural, one {# sentence} other {# sentences}} in {docs, plural, one {# document} other {# documents}}.',
      applied,
    );
  }
  const { docName, status, partial, unsure } = out.failed;
  const parts = [
    status === 409
      ? t('Stopped at {name}: it changed since the preview.', { name: docName })
      : t('Stopped at {name}: {reason}.', {
          name: docName,
          reason: reason(out.failed).trim().replace(/\.+$/, ''),
        }),
  ];
  parts.push(
    partial
      ? t('{name} is partly changed.', { name: docName })
      : unsure
        ? t('{name} may have changed.', { name: docName })
        : t('{name} is unchanged.', { name: docName }),
  );
  if (out.docsChanged) {
    parts.push(
      t(
        'Changed {n, plural, one {# sentence} other {# sentences}} in {docs, plural, one {# document} other {# documents}} before it.',
        applied,
      ),
    );
  }
  return parts.join(' ');
}

// A document's writes go as ONE batch: the lemma spans a new relation needs,
// each made under an id minted here so the relation can name it, then every
// other write in WRITE_ORDER, in one transaction, so a refusal leaves the document as it was. A batch past MAX_BATCH_OPS cannot be
// one transaction and is sent as consecutive requests, with the document lock
// held across them so no one else writes in between. A refusal that may leave
// writes behind is thrown with `partial` set, and a request whose outcome is
// unknown (isUnknownOutcome) with `unsure`, since it may have landed.
async function applyToDocument(client, docId, doc, rows) {
  const writer = doc.writer;
  const createStamp = writer.createStamp || undefined;
  // Word → lemma span id, from the sentence graphs plus the spans created below.
  const lemmaOf = new Map();
  for (const r of rows)
    for (const n of r.nodes.values()) if (n.spanIds.lemma) lemmaOf.set(n.id, n.spanIds.lemma);

  const tokens = rows.flatMap((r) => r.writes.tokens);
  const lemmas = rows.flatMap((r) => r.writes.lemmaCreates);
  const main = rows.flatMap((r) => r.writes.main);

  for (const w of lemmas) lemmaOf.set(w.node, uuidv7());
  const queueChanges = (b) => {
    lemmas.forEach((w) =>
      b.spans.create(w.layer, w.tokens, w.value, w.metadata ?? createStamp, undefined, {
        id: lemmaOf.get(w.node),
      }),
    );
    queueMain(b, [...main, ...tokens], writer, createStamp, lemmaOf);
  };

  // An update may carry a stamp beside it, so a main write is at most two ops.
  const changeOps = lemmas.length + tokens.length + 2 * main.length;
  if (changeOps <= MAX_BATCH_OPS) {
    try {
      await client.batched(queueChanges);
    } catch (e) {
      if (isUnknownOutcome(e)) e.unsure = true;
      throw e;
    }
    return;
  }

  // Past MAX_BATCH_OPS the requests before a refused one landed: the client
  // counts what they stored (`committed`). A first request refused leaves the
  // document unchanged. A lock found lost after the last request landed is no
  // failure: every change is stored.
  let landed = false;
  try {
    await client.documents.locked(docId, async () => {
      try {
        await client.batched(queueChanges);
        landed = true;
      } catch (e) {
        e.partial = (e.committed ?? 0) > 0;
        e.unsure = !e.partial && isUnknownOutcome(e);
        throw e;
      }
    });
  } catch (e) {
    if (!landed) throw e;
  }
}

// The order the writes go in: every relation delete before any relation is
// made or moved, so no request of a batch split past MAX_BATCH_OPS ends on a
// word with two heads, which the server's one-head rule refuses. A deleted
// span takes the relations on it, and a deleted word its spans, so both wait
// until the relations a rule moved off them are moved and relabelled.
const WRITE_ORDER = {
  deleteRelation: 0,
  setSource: 1,
  setTarget: 1,
  updateRelation: 2,
  deleteSpan: 3,
  deleteToken: 4,
};
export const inWriteOrder = (main) =>
  main
    .map((w, i) => [w, i])
    .sort(([a, i], [b, j]) => (WRITE_ORDER[a.op] ?? 5) - (WRITE_ORDER[b.op] ?? 5) || i - j)
    .map(([w]) => w);

// Every span and relation write, each create under an id minted here. A person's edit of a machine or contributed
// value carries the writer's stamp, in the same batch as the value: a
// verifier's makes it theirs, as a typed edit does (writer.valueEditStamp).
// The diff writes only values that changed. A relation whose head moved
// becomes the person's, as a re-point in the editor does
// (writer.repointStamp), which also covers a label changed with it.
function queueMain(b, main, writer, createStamp, lemmaOf) {
  const moved = new Set(
    main.filter((w) => w.op === 'setSource' || w.op === 'setTarget').map((w) => w.id),
  );
  const repointed = new Set();
  const repoint = (w) => {
    if (repointed.has(w.id)) return;
    repointed.add(w.id);
    const stamp = writer.repointStamp(w.metadata);
    if (stamp) b.relations.patchMetadata(w.id, metadataOps(stamp));
  };
  for (const w of inWriteOrder(main)) {
    switch (w.op) {
      case 'updateSpan': {
        b.spans.update(w.id, w.value);
        const stamp = writer.valueEditStamp(w.metadata, { value: w.value });
        if (stamp) b.spans.patchMetadata(w.id, metadataOps(stamp));
        break;
      }
      case 'createSpan':
        b.spans.create(w.layer, w.tokens, w.value, createStamp, undefined, { id: uuidv7() });
        break;
      case 'deleteSpan':
        b.spans.delete(w.id);
        break;
      case 'updateRelation': {
        b.relations.update(w.id, w.value);
        if (moved.has(w.id)) break;
        const stamp = writer.valueEditStamp(w.metadata, { value: w.value });
        if (stamp) b.relations.patchMetadata(w.id, metadataOps(stamp));
        break;
      }
      case 'setSource':
        b.relations.setSource(w.id, lemmaOf.get(w.node));
        repoint(w);
        break;
      case 'setTarget':
        b.relations.setTarget(w.id, lemmaOf.get(w.node));
        repoint(w);
        break;
      case 'deleteRelation':
        b.relations.delete(w.id);
        break;
      case 'deleteToken':
        b.tokens.delete(w.id);
        break;
      case 'createRelation':
        b.relations.create(
          w.layer,
          lemmaOf.get(w.src),
          lemmaOf.get(w.tgt),
          w.value,
          // A suppressor carries its own key, and as a person's edit the
          // writer's stamp beside it (R34).
          'metadata' in w ? { ...w.metadata, ...createStamp } : createStamp,
          undefined,
          { id: uuidv7() },
        );
        break;
      default:
        throw new Error(`Unknown write ${w.op}`); // i18n-ignore: an invariant, for developers
    }
  }
}
