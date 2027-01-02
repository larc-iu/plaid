// Orchestration for the project Bulk Edit tab: find the documents a change
// touches, load them, plan the rows (bulkPlan.js), and apply the selected
// rows as writes. Every apply runs under ONE client operation, so the
// History drawer shows a single revertable "Respell kat → cat (412 words)"
// entry per document rather than hundreds of writes.
//
// A change of a field finds its matches with a search pattern (src/search),
// which answers with the very tokens to change. Respell and Re-analyze use
// Validation's per-document count queries: the server tells us WHICH documents
// contain matches (fast, uncapped). The rows are then computed locally from
// each document's derived sentences with the same code the editor renders
// from. That keeps the preview exact (offsets, morpheme
// forms, current analyses) without asking the query language to project things
// it can't.

import { IgtDocument, loadProjectVocabularies, rebaseVocabLinks } from '@/domain/IgtDocument';
import { readLayerIds } from '@/domain/documentReads';
import { readAll, readInOrder } from '@ui/lib/documentReads.js';
import { shareVocabularies } from '@/domain/vocabLookup';
import { readIgnoredTokens } from '@/domain/igtConfig';
import { respelledTime, sendWordTimes } from '@/domain/wordTimes';
import { MODES } from '@/domain/tagsets';
import { chunk, withMintedIds } from '@/domain/bulk';
import { planSheetDoc, repeatedIds, valuesNow, wouldWrite } from './sheetPlan.js';
import { dropPrecedent } from '@/domain/precedentCache';
import { readVocabulary } from '@/domain/vocabCache';
import { extractAnalysis, analysisSignature } from '@/domain/analysisMemory';
import { humanizeError, isChangedElsewhere, statusOf } from '@ui/lib/errors.js';
import { atVersion } from '@ui/domain/atVersion.js';
import { t } from '@ui/lib/i18n.js';
import {
  metadataOps,
  sameStoredValue,
  FORM_PROBS_KEY,
  VALUE_PROBS_KEY,
  retypedSegmentStamps,
} from '@larc-iu/plaid-client';
import { findTargets } from '@/search/index.js';
import { elementsOfWord, markingOf } from '@/components/shared/marking.js';
import { matchesOf } from '../search/matchedTokens.js';
import { compilePattern } from '../search/compilePattern.js';
import { buildMatchSpec, hitsByDocQueries } from '../search/searchQueries.js';
import { sentenceStates } from './sentenceStates.js';
import {
  collectRespellRows,
  collectLexiconRows,
  collectFieldRows,
  countHidden,
  collectOccurrenceRows,
  respellOps,
  respellBarred,
  blank,
} from './bulkPlan.js';

// Every apply, under one operation. The writes reach documents no editor has
// open, so the project precedent reads an editor took before them (the
// guesses, the lexicon popover's ranking) are dropped, whether the writes
// all landed or not. The operation is a bulk edit, and `action` (respell,
// replace, set, clear, reanalyze, merge, spreadsheet) says which, for a reader
// of the audit log.
async function writeAcrossDocuments(client, label, action, fn) {
  try {
    return await client.withOperation(label, fn, { kind: 'bulk-edit', ref: `action:${action}` });
  } finally {
    dropPrecedent();
  }
}

// Documents with at least one server-side match for `domain`/`spec`, busiest
// first: [[docId, count], ...].
async function findDocs(client, domain, spec) {
  const results = await Promise.all(hitsByDocQueries(domain, spec).map((q) => client.query(q)));
  const counts = new Map();
  for (const r of results) {
    for (const [docId, n] of r?.results || [])
      counts.set(String(docId), (counts.get(String(docId)) || 0) + n);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

// Read the documents a change touches, four at a time and in the order
// given (documentReads.js), each narrowed to `layers`. `onProgress(done,
// total)` drives the progress line. Each IgtDocument gets its own link-free
// copy of the vocabulary map, since the constructor folds that document's
// links into it. The entry lists inside are shared by every document.
async function loadDocs(client, project, docEntries, vocabularies, onProgress, layers) {
  const raws = await readAll(
    docEntries.map(([docId]) => docId),
    (docId) => client.documents.get(docId, true, undefined, layers),
    { onProgress },
  );
  return raws.map(
    (raw) =>
      new IgtDocument({
        raw,
        project,
        vocabularies: rebaseVocabLinks(vocabularies),
        client,
        projectId: project.id,
      }),
  );
}

// The project's vocabularies, all of them or an error: a preview planned
// without one would miss its entries, or write an analysis without its links.
async function readVocabularies(client, project) {
  const { vocabularies, failedCount } = await loadProjectVocabularies(client, project);
  if (failedCount)
    throw new Error(
      t(
        '{n, plural, one {# vocabulary} other {# vocabularies}} could not be read. Preview again.',
        { n: failedCount },
      ),
    );
  return vocabularies;
}

// The version each document had when the preview read it: { [docId]: version }.
const versionsOf = (docs) => Object.fromEntries(docs.map((d) => [d.id, d.raw?.version]));

// One document's preview rows, sent at the version the preview read. A
// document changed since then is refused whole: it is read again
// (`replan(docId)`, resolving to { version, rows }), and the rows that still
// read as the preview showed them (`same(previewRow, freshRow)`) are sent
// once more, as re-planned, at the version just read. A row that already
// reads as the preview's new value (`landed(previewRow, nowRow)`, against the
// re-read's `now`, every entity as it reads, and undefined for one that is
// gone) is counted as sent: it is this run's own write from an attempt whose
// answer was lost. The rest are
// skipped, and every row but those when the document is refused a second
// time. `send(rows)` makes the writes. Resolves to { sent, skipped }, both
// lists of the preview's rows.
async function sendDocument(client, { docId, version, rows, replan, same, landed, send }) {
  try {
    await atVersion(client, docId, version, () => send(rows));
    return { sent: rows, skipped: [] };
  } catch (e) {
    // A value for a field deleted since is a 400. Any other fault of the
    // request is refused again below, and stops the run there.
    if (!isChangedElsewhere(e) && statusOf(e) !== 400) throw e;
  }
  let fresh;
  try {
    fresh = await replan(docId);
  } catch (e) {
    // A read that names a deleted field is a 400 too.
    if (unreadable(e) || statusOf(e) === 400) return { sent: [], skipped: rows };
    throw e;
  }
  const freshById = new Map(fresh.rows.map((r) => [r.id, r]));
  const kept = rows.filter((r) => freshById.has(r.id) && same(r, freshById.get(r.id)));
  const keptSet = new Set(kept);
  const already = rows.filter(
    (r) => !keptSet.has(r) && landed && fresh.now && landed(r, fresh.now.get(r.id)),
  );
  const alreadySet = new Set(already);
  const skipped = rows.filter((r) => !keptSet.has(r) && !alreadySet.has(r));
  if (!kept.length) return { sent: already, skipped };
  try {
    await atVersion(client, docId, fresh.version, () => send(kept.map((r) => freshById.get(r.id))));
    return { sent: [...already, ...kept], skipped };
  } catch (e) {
    if (!isChangedElsewhere(e)) throw e;
    return { sent: already, skipped: [...skipped, ...kept] };
  }
}

// Every entity a collector plans over, as it reads now: the collector run
// with a substitution that changes nothing, so each row's `old` is the
// current value. Map id -> row.
const readingNow = (collect, doc, ...args) => new Map(collect(doc, ...args).map((r) => [r.id, r]));

// A document read again that cannot be read: deleted since the preview (404),
// or no longer this person's to read (403). Its rows are skipped.
const unreadable = (e) => statusOf(e) === 404 || statusOf(e) === 403;

// Rows grouped by document, in first-seen order: Map docId -> rows.
const rowsByDoc = (rows) => {
  const byDoc = new Map();
  for (const r of rows) {
    if (!byDoc.has(r.docId)) byDoc.set(r.docId, []);
    byDoc.get(r.docId).push(r);
  }
  return byDoc;
};

// ---- respell --------------------------------------------------------------

export async function planRespell(
  client,
  project,
  layerInfo,
  { find, matchType, apply, canRespellIn },
  onProgress,
) {
  const domain = { kind: 'token', layerId: layerInfo.primaryTokenLayer.id };
  const [docEntries, vocabularies] = await Promise.all([
    findDocs(client, domain, buildMatchSpec(find, matchType)),
    readVocabularies(client, project),
  ]);
  // The text, the words and the morphemes: no annotation field. The entries give
  // a linked morpheme the type that draws its joiner.
  shareVocabularies(vocabularies);
  const layers = readLayerIds(project, { spans: [] });
  const docs = await loadDocs(client, project, docEntries, vocabularies, onProgress, layers);
  const rows = docs.flatMap((doc) => collectRespellRows(doc, apply));
  const lexiconRows = collectLexiconRows(vocabularies, apply, canRespellIn);
  // One document read again and planned with the same substitution, for a
  // document that changed between Preview and Apply.
  const replan = async (docId) => {
    const [doc] = await loadDocs(client, project, [[docId]], vocabularies, undefined, layers);
    return {
      version: doc.raw?.version,
      rows: collectRespellRows(doc, apply),
      now: readingNow(collectRespellRows, doc, (v) => v),
    };
  };
  return { rows, lexiconRows, docs, versions: versionsOf(docs), replan };
}

// A respell row still reads as the preview showed it: the same word and the
// same new spelling, and, when they are respelled too, the same morpheme
// forms following it.
const formsOf = (row) => (row.morphemes || []).map(({ id, old, new: next }) => [id, old, next]);
const sameRespell = (includeMorphemes) => (a, b) =>
  a.old === b.old &&
  a.new === b.new &&
  (!includeMorphemes || JSON.stringify(formsOf(a)) === JSON.stringify(formsOf(b)));

// A respell row already reads as respelled: the word, and when they are
// respelled too, its morpheme forms.
const landedRespell = (includeMorphemes) => (row, now) =>
  !!now &&
  now.old === row.new &&
  (!includeMorphemes ||
    (row.morphemes || []).every(
      (m) => (now.morphemes || []).find((x) => x.id === m.id)?.old === m.new,
    ));

// The selected lexicon rows whose entry still has the form the preview read,
// read again from each vocabulary (`kept`), and the ones that already have the
// new form (`landed`), which is this run's own write from an attempt whose
// answer was lost. Any other renamed or deleted entry is in neither.
async function unchangedEntries(client, lexiconRows) {
  const byVocab = new Map();
  for (const r of lexiconRows) {
    if (!byVocab.has(r.vocabId)) byVocab.set(r.vocabId, []);
    byVocab.get(r.vocabId).push(r);
  }
  const kept = [];
  const landed = [];
  for (const [vocabId, vocabRows] of byVocab) {
    const vocab = await readVocabulary(client, vocabId);
    const formOf = new Map((vocab?.items || []).map((it) => [it.id, it.form]));
    for (const r of vocabRows) {
      if (formOf.get(r.id) === r.old) kept.push(r);
      else if (formOf.get(r.id) === r.new) landed.push(r);
    }
  }
  return { kept, landed };
}

// Apply selected respell rows. Per document: one text update carrying every
// selected whole-token replace, and the morpheme forms it renames, in one
// atomic batch however many morphemes there are. The text edit and the forms
// that spell the same words must land together or the document reads as half
// respelled. Lexicon entries follow in their own requests. Each respelled
// form carries the stamp of `writer`, the person's writerPolicy, as a field
// replace's does.
//
// A text replace names offsets in the text as the preview read it, so each
// document's batch carries the version the preview read (`versions`), and a
// document changed since then is refused whole, read again, and respelled
// where its words still read as they did (`replan`, see sendDocument). A
// lexicon entry is renamed only while it still has the form the preview
// read. Returns { docsChanged, wordsChanged, morphemesChanged,
// entriesChanged, wordsSkipped, entriesSkipped, failed? }, `failed` when it
// stopped partway after something landed (see stoppedOrDone).
//
// A row that landed or was skipped is marked `applied` and left out of a
// later apply of the same plan, which would otherwise respell a document a
// second time.
export async function applyRespell(
  client,
  { rows, lexiconRows, versions, replan },
  { writer, includeMorphemes, includeLexicon, label, onProgress },
) {
  // A row that would empty a word or a form is never written, whoever ticked it.
  const writable = (r) => !respellBarred(r, includeMorphemes);
  const byDoc = rowsByDoc(rows.filter((r) => !r.applied && writable(r)));
  const out = {
    docsChanged: 0,
    wordsChanged: 0,
    morphemesChanged: 0,
    entriesChanged: 0,
    wordsSkipped: 0,
    entriesSkipped: 0,
  };
  // A respelled form carries the writer's stamp, as a replaced one does.
  const formPatches = (part) =>
    part.map((m) => ({
      id: m.id,
      metadata: [
        { op: 'set', path: ['form'], value: m.new },
        ...metadataOps(
          writer.valueEditStamp(m.metadata, {
            changes: !sameStoredValue(m.old, m.new),
            value: m.new,
            probsKey: FORM_PROBS_KEY,
          }),
        ),
      ],
    }));
  const morphemesOf = (docRows) => (includeMorphemes ? docRows.flatMap((r) => r.morphemes) : []);
  // A segment whose text a respelled word changes is stamped as a Baseline
  // save stamps it, a verifier's making it theirs and a contributor's
  // marking it contributed, so a respelled machine segment counts as checked.
  const segmentPatches = (docRows) => {
    const segs = new Map();
    for (const r of docRows) for (const g of r.segments || []) segs.set(g.id, g);
    return retypedSegmentStamps([...segs.values()], docRows, (md) => writer.valueEditStamp(md)).map(
      ({ id, metadata }) => ({ id, metadata: metadataOps(metadata) }),
    );
  };

  // A respelled word keeps its time (wordTimes.js).
  const wordTimes = (docRows) =>
    new Map(
      docRows
        .map((r) => [r.id, respelledTime(r.metadata, r.old, r.new)])
        .filter(([, patch]) => patch),
    );

  await writeAcrossDocuments(client, label, 'respell', async () => {
    let n = 0;
    for (const [docId, docRows] of byDoc) {
      onProgress?.((n += 1), byDoc.size);
      const res = await sendDocument(client, {
        docId,
        version: versions?.[docId],
        rows: docRows,
        replan,
        same: sameRespell(includeMorphemes),
        landed: landedRespell(includeMorphemes),
        // Every chunk of morpheme forms rides in the same batch as the text
        // edit, so the document lands whole or not at all.
        send: (planned) => {
          const toSend = planned.filter(writable);
          if (!toSend.length) return Promise.resolve([]);
          return client.batched(async (b) => {
            b.texts.update(toSend[0].textId, respellOps(toSend));
            for (const part of chunk(morphemesOf(toSend))) b.tokens.bulkUpdate(formPatches(part));
            for (const part of chunk(segmentPatches(toSend))) b.tokens.bulkUpdate(part);
            sendWordTimes(b, wordTimes(toSend));
          });
        },
      }).catch((error) => {
        out.failed = { docName: docRows[0]?.docName ?? null, error };
        return null;
      });
      if (!res) return;
      const { sent, skipped } = res;
      docRows.forEach((r) => (r.applied = true));
      if (sent.length) out.docsChanged += 1;
      out.wordsChanged += sent.length;
      out.morphemesChanged += morphemesOf(sent).length;
      out.wordsSkipped += skipped.length;
    }
    if (includeLexicon) {
      try {
        const open = lexiconRows.filter((r) => !r.applied && !r.locked && !r.invalid);
        if (open.length) onProgress?.(t('Respelling lexicon entries…'));
        const { kept, landed } = await unchangedEntries(client, open);
        landed.forEach((r) => (r.applied = true));
        out.entriesChanged += landed.length;
        const keptSet = new Set(kept);
        for (const r of open) {
          if (keptSet.has(r) || r.applied) continue;
          r.applied = true;
          out.entriesSkipped += 1;
        }
        for (const part of chunk(kept)) {
          await client.vocabItems.bulkUpdate(
            part.map((r) => ({
              id: r.id,
              form: r.new,
              ...(r.morphType
                ? { metadata: [{ op: 'set', path: ['morphType'], value: r.morphType }] }
                : {}),
            })),
          );
          part.forEach((r) => (r.applied = true));
          out.entriesChanged += part.length;
        }
      } catch (error) {
        out.failed = { docName: null, error };
      }
    }
  });
  return stoppedOrDone(out, out.docsChanged + out.entriesChanged);
}

// A run that failed partway: with nothing written, its error is thrown as
// before. With something written, the run resolves with `failed`
// ({ docName, error }: the document it stopped at, null for the lexicon
// entries), so the toast can say what landed before the stop.
const stoppedOrDone = (out, written) => {
  if (out.failed && !written) throw out.failed.error;
  return out;
};

// ---- field ----------------------------------------------------------------

/**
 * For a pattern that looks for several things, the marks of a row's sentence: a
 * function of a row that answers every word the pattern matched something in, in
 * its colours, the word to change in heavier type. Null for a pattern that looks
 * for one thing, whose rows mark the word to change alone. Worked out as asked,
 * since a preview has thousands of rows and shows a page of them.
 */
function coloursOf(search, docById, byDoc) {
  const marking = markingOf(search.elements);
  if (!marking) return null;
  const readOf = new Map();
  return ({ docId, sentenceIndex, hitBegin }) => {
    const doc = docById.get(docId);
    if (!readOf.has(docId)) readOf.set(docId, matchesOf(search, doc, [[...byDoc.get(docId)]]));
    const sentence = doc.sentences[sentenceIndex];
    const matched = readOf.get(docId)(sentence)?.matched;
    return sentence.tokens.flatMap((word) => {
      const elements = elementsOfWord(word, matched, marking);
      if (!elements) return [];
      const className = word.begin === hitBegin ? 'font-semibold' : undefined;
      return [
        {
          begin: word.begin - sentence.begin,
          end: word.end - sentence.begin,
          look: { ...marking.look(elements), className },
        },
      ];
    });
  };
}

/** A pattern with more matches than core answers with. */
export class TooManyMatchesError extends Error {
  constructor() {
    super(t('Over 100,000 matches. Narrow the pattern.'));
    this.name = 'TooManyMatchesError';
  }
}

/**
 * Plan a change of one field on what a search pattern matches. `name` is the
 * item of the pattern to change (one of targetChoices()'s, null for its only
 * item), `target` the field (a Search-tab domain, of the item's unit) and
 * `change` buildChange's. `entryTypes` reads the lexicon too, for a tagset
 * that reads a gloss by its morpheme's type.
 *
 * The pattern is run once, here. Throws its SearchPatternError, or
 * TooManyMatchesError before any document is read, or an error where a matched
 * document was saved between the pattern's answer and its read. Returns { rows, versions,
 * replan, unchanged, hidden, marksOf }: how many matches keep their value, how
 * many are morphemes on ignored tokens, which no document shows, and what marks
 * a row's sentence as the Search tab would (coloursOf).
 */
export async function planField(
  client,
  project,
  layerInfo,
  { pattern, name, target, change, entryTypes = false },
  onProgress,
) {
  const search = await compilePattern(client, project, layerInfo, pattern, { change: { name } });
  const versions = new Map(
    (await client.projects.listDocuments(project.id)).map((d) => [d.id, d.version]),
  );
  const { byDoc, truncated } = await findTargets(client, search);
  if (truncated) throw new TooManyMatchesError();
  const vocabularies = entryTypes && byDoc.size ? await readVocabularies(client, project) : {};
  // The field changed and the fields the pattern reads.
  const spans = new Set(search.reads.layers);
  if (target.kind === 'span') spans.add(target.layerId);
  const layers = readLayerIds(project, { spans: [...spans] });
  const docs = await loadDocs(
    client,
    project,
    // Most matches first.
    [...byDoc].sort((a, b) => b[1].size - a[1].size),
    vocabularies,
    onProgress,
    layers,
  );
  if (docs.some((d) => d.raw?.version !== versions.get(d.id)))
    throw new Error(t('A document changed during the preview. Preview again.'));
  const found = docs.reduce((n, d) => n + byDoc.get(d.id).size, 0);
  const rows = docs.flatMap((d) => collectFieldRows(d, target, change, byDoc.get(d.id)));
  const hidden = docs.reduce((n, d) => n + countHidden(d, byDoc.get(d.id)), 0);
  const docById = new Map(docs.map((d) => [d.id, d]));
  const reads = { ...search.reads, layers: spans };
  // One document read again, for one that changed between Preview and Apply:
  // the same matches, but only in the sentences that read as they did, since
  // in any other the pattern may no longer match.
  const replan = async (docId) => {
    const [doc] = await loadDocs(client, project, [[docId]], vocabularies, undefined, layers);
    const was = sentenceStates(docById.get(docId), reads);
    const is = sentenceStates(doc, reads);
    const ids = byDoc.get(docId);
    return {
      version: doc.raw?.version,
      rows: collectFieldRows(doc, target, change, ids).filter(
        (r) => is.get(r.sentenceId) === was.get(r.sentenceId),
      ),
      now: fieldValuesNow(doc, target, ids),
    };
  };
  return {
    rows,
    versions: versionsOf(docs),
    replan,
    unchanged: found - hidden - rows.length,
    hidden,
    marksOf: coloursOf(search, docById, byDoc),
  };
}

// The value each match has now, under its token's id and its annotation's:
// { old }.
const fieldValuesNow = (doc, target, ids) => {
  const now = new Map();
  for (const r of collectFieldRows(doc, target, { action: 'read', apply: (v) => v }, ids))
    now.set(r.id, r);
  if (target.kind !== 'span') return now;
  const layer = doc.layerInfo.spanLayers[target.scope].find((l) => l.id === target.layerId);
  for (const span of layer?.spans || [])
    for (const id of span.tokens || []) if (ids.has(id)) now.set(id, { old: span.value ?? '' });
  return now;
};

// A value still reads as the preview showed it.
const sameValue = (a, b) => a.old === b.old && a.new === b.new;

// A value already reads as the preview's new one. A cleared span is gone.
const landedValue = (row, now) => (now ? now.old === row.new : clears(row));

// A span row the replacement empties: the span is deleted, never stored as ''.
const clears = (row) => row.kind === 'span' && blank(row.new);

// Annotation values, new ones among them, or morpheme forms, one document at a
// time, each document's in one batch carrying the version the preview read. A document changed since
// then is read again, and only the values that still read as the preview
// showed them are replaced (see sendDocument). Returns { changed, skipped,
// failed }, and `cleared`, how many of `changed` were cleared, when any were.
//
// A row that landed or was skipped is marked `applied` and left out of a
// later apply of the same plan, as Respell's are, so Apply again after a
// stop partway sends only the documents that did not land. A stop after a
// document landed resolves with `failed` (see stoppedOrDone).
//
// `writer` is the person's writerPolicy. Each value carries its stamp in the
// same entry, read from the entity as the send found it: a verifier's
// replace makes machine and contributed values theirs, every provenance key
// gone, and a contributor's marks them contributed, with the producer's
// probability for the new value when it weighed one and none when it did
// not, as a typed edit does. A new annotation carries the writer's create
// stamp. `action` is what the change does (buildChange), for the audit log.
export async function applyField(
  client,
  { rows, versions, replan },
  { writer, label, action = 'replace', onProgress },
) {
  const stampOps = (r) =>
    metadataOps(
      writer.valueEditStamp(r.metadata, {
        changes: !sameStoredValue(r.old, r.new),
        value: r.new,
        probsKey: r.kind === 'morphForm' ? FORM_PROBS_KEY : VALUE_PROBS_KEY,
      }),
    );
  let changed = 0;
  let cleared = 0;
  let skipped = 0;
  let failed = null;
  // A span the replacement empties is deleted in the same batch, and a
  // morpheme form it empties is never written (collectFieldRows marks it).
  const send = (planned) => {
    const docRows = planned.filter((r) => !r.invalid);
    if (!docRows.length) return Promise.resolve([]);
    return client.batched(async (b) => {
      const spanRows = docRows.filter((r) => r.kind === 'span' && !clears(r));
      const createRows = docRows.filter((r) => r.kind === 'create');
      const clearRows = docRows.filter(clears);
      const morphRows = docRows.filter((r) => r.kind === 'morphForm');
      for (const part of chunk(spanRows)) {
        b.spans.bulkUpdate(
          part.map((r) => {
            const ops = stampOps(r);
            return { id: r.id, value: r.new, ...(ops.length ? { metadata: ops } : {}) };
          }),
        );
      }
      for (const part of chunk(createRows)) {
        b.spans.bulkCreate(
          withMintedIds(
            part.map((r) => ({
              spanLayerId: r.layerId,
              tokens: [r.id],
              value: r.new,
              ...(writer.createStamp ? { metadata: { ...writer.createStamp } } : {}),
            })),
          ),
        );
      }
      for (const part of chunk(clearRows)) b.spans.bulkDelete(part.map((r) => r.id));
      for (const part of chunk(morphRows)) {
        b.tokens.bulkUpdate(
          part.map((r) => ({
            id: r.id,
            metadata: [{ op: 'set', path: ['form'], value: r.new }, ...stampOps(r)],
          })),
        );
      }
    });
  };
  await writeAcrossDocuments(client, label, action, async () => {
    const byDoc = rowsByDoc(rows.filter((r) => !r.applied && !r.invalid));
    let n = 0;
    for (const [docId, docRows] of byDoc) {
      onProgress?.((n += 1), byDoc.size);
      const out = await sendDocument(client, {
        docId,
        version: versions?.[docId],
        rows: docRows,
        replan,
        same: sameValue,
        landed: landedValue,
        send,
      }).catch((error) => {
        failed = { docName: docRows[0]?.docName ?? null, error };
        return null;
      });
      if (!out) return;
      docRows.forEach((r) => (r.applied = true));
      changed += out.sent.length;
      cleared += out.sent.filter(clears).length;
      skipped += out.skipped.length;
    }
  });
  return stoppedOrDone(
    { changed, skipped, ...(cleared ? { cleared } : {}), ...(failed ? { failed } : {}) },
    changed,
  );
}

// ---- spreadsheet --------------------------------------------------------------

/**
 * A spreadsheet's plan (sheetPlan.js): `sheet` is readSheet's, `targets` the
 * mapped columns. Each document the file names is read once, four at a time,
 * with every field, and a document that cannot be read (deleted, or not this
 * person's) skips its rows. Returns { rows, skips, blanks, unchanged, docs,
 * versions, replan }, `skips` with each one's `docId`.
 */
export async function planSheet(client, project, sheet, targets, onProgress) {
  const twice = repeatedIds(sheet.rows);
  const byDoc = new Map();
  const skips = [];
  let blanks = 0;
  const skipAll = (rs, reason, docId) => {
    for (const r of rs) skips.push({ reason, line: r.line, id: r.id, docId });
  };
  for (const r of sheet.rows) {
    // A row that would write nothing is never read for, nor listed.
    if (!wouldWrite(r, targets)) {
      blanks += targets.length;
      continue;
    }
    if (!UUID.test(r.docId)) {
      skipAll([r], 'document', r.docId);
      continue;
    }
    if (!r.id) {
      skipAll([r], 'missing', r.docId);
      continue;
    }
    if (!byDoc.has(r.docId)) byDoc.set(r.docId, []);
    byDoc.get(r.docId).push(r);
  }
  const layers = readLayerIds(project);
  const read = (docId) => client.documents.get(docId, true, undefined, layers ?? undefined);
  // Under mixed, a gloss is read by its morpheme's type, which the lexicon can
  // give.
  const vocabularies = targets.some((x) => x.scope === 'morpheme' && x.tagset?.mode === MODES.MIXED)
    ? await readVocabularies(client, project)
    : {};
  shareVocabularies(vocabularies);
  const docOf = (raw) =>
    new IgtDocument({
      raw,
      project,
      vocabularies: rebaseVocabLinks(vocabularies),
      client,
      projectId: project.id,
    });
  const rows = [];
  const docs = [];
  let unchanged = 0;
  const ids = [...byDoc.keys()];
  let done = 0;
  for await (const { id, value, error } of readInOrder(ids, read)) {
    onProgress?.((done += 1), ids.length);
    // A document deleted, not this person's, refused as asked for (400), or
    // in another project: its rows are skipped, and the rest planned. The
    // project is checked here, never left to the server's refusal of this
    // project's layers.
    if (error) {
      if (!unreadable(error) && statusOf(error) !== 400) throw error;
      skipAll(byDoc.get(id), 'document', id);
      continue;
    }
    if (String(value?.project) !== String(project.id)) {
      skipAll(byDoc.get(id), 'document', id);
      continue;
    }
    const doc = docOf(value);
    docs.push(doc);
    const part = planSheetDoc(doc, byDoc.get(id), targets, twice);
    rows.push(...part.rows);
    skips.push(...part.skips.map((s) => ({ ...s, docId: id })));
    blanks += part.blanks;
    unchanged += part.unchanged;
  }
  // One document read again and planned from the same rows, for a document
  // that changed between Preview and Apply.
  const replan = async (docId) => {
    const doc = docOf(await read(docId));
    const mine = byDoc.get(docId) || [];
    return {
      version: doc.raw?.version,
      rows: planSheetDoc(doc, mine, targets, twice).rows,
      now: valuesNow(doc, mine, targets),
    };
  };
  return { rows, skips, blanks, unchanged, docs, versions: versionsOf(docs), replan };
}

// A document id as core mints them. Anything else in the column (a note, a
// damaged cell) names no document.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A spreadsheet's change still reads as the preview showed it.
const sameSheetChange = (a, b) => a.kind === b.kind && a.old === b.old && a.new === b.new;

// Write the selected changes of a spreadsheet, one document at a time, each
// document's in one batch at the version the preview read: a changed value
// is a span update, a value for a token with none is a new span, one request
// per field. A document changed since the preview is read again, and only the
// changes whose rows still check as downloaded are written (see
// sendDocument). The whole run is one operation, a bulk edit.
//
// `writer` is the person's writerPolicy, as for Replace in a field: a changed
// value carries valueEditStamp, and a new span the create stamp. Returns {
// changed, created, docsChanged, skipped, failed? }, `created` how many of
// `changed` were new spans. Rows that landed or were skipped are marked
// `applied`, as Replace's are.
export async function applySheet(
  client,
  { rows, versions, replan },
  { writer, label, onProgress },
) {
  let changed = 0;
  let created = 0;
  let docsChanged = 0;
  let skipped = 0;
  let failed = null;
  const send = (planned) =>
    client.batched(async (b) => {
      const updates = planned.filter((r) => r.kind === 'update');
      for (const part of chunk(updates)) {
        b.spans.bulkUpdate(
          part.map((r) => {
            const ops = metadataOps(
              writer.valueEditStamp(r.metadata, {
                changes: !sameStoredValue(r.old, r.new),
                value: r.new,
                probsKey: VALUE_PROBS_KEY,
              }),
            );
            return { id: r.spanId, value: r.new, ...(ops.length ? { metadata: ops } : {}) };
          }),
        );
      }
      // The bulk create takes one field per request.
      const byLayer = new Map();
      for (const r of planned.filter((x) => x.kind === 'create')) {
        if (!byLayer.has(r.layerId)) byLayer.set(r.layerId, []);
        byLayer.get(r.layerId).push(r);
      }
      for (const [layerId, creates] of byLayer) {
        for (const part of chunk(creates)) {
          b.spans.bulkCreate(
            withMintedIds(
              part.map((r) => ({
                spanLayerId: layerId,
                tokens: [r.tokenId],
                value: r.new,
                ...(writer.createStamp ? { metadata: { ...writer.createStamp } } : {}),
              })),
            ),
          );
        }
      }
    });
  await writeAcrossDocuments(client, label, 'spreadsheet', async () => {
    const byDoc = rowsByDoc(rows.filter((r) => !r.applied));
    let n = 0;
    for (const [docId, docRows] of byDoc) {
      onProgress?.((n += 1), byDoc.size);
      const out = await sendDocument(client, {
        docId,
        version: versions?.[docId],
        rows: docRows,
        replan,
        same: sameSheetChange,
        landed: landedValue,
        send,
      }).catch((error) => {
        failed = { docName: docRows[0]?.docName ?? null, error };
        return null;
      });
      if (!out) return;
      docRows.forEach((r) => (r.applied = true));
      if (out.sent.length) docsChanged += 1;
      changed += out.sent.length;
      created += out.sent.filter((r) => r.kind === 'create').length;
      skipped += out.skipped.length;
    }
  });
  return stoppedOrDone(
    { changed, created, docsChanged, skipped, ...(failed ? { failed } : {}) },
    changed,
  );
}

// ---- reanalyze --------------------------------------------------------------

export async function planReanalyze(client, project, layerInfo, form, onProgress) {
  const domain = { kind: 'token', layerId: layerInfo.primaryTokenLayer.id };
  const [docEntries, vocabularies] = await Promise.all([
    findDocs(client, domain, form),
    readVocabularies(client, project),
  ]);
  // These documents will be MUTATED (bulkReplaceAnalyses), so they need the
  // real item tables to resolve the analysis's vocab links, and every field
  // an analysis can carry. The entry lists are shared, so each index over
  // them is built once for the run rather than once per document.
  shareVocabularies(vocabularies);
  const layers = readLayerIds(project);
  const docs = await loadDocs(client, project, docEntries, vocabularies, onProgress, layers);
  const ignoredCfg = readIgnoredTokens(layerInfo.primaryTokenLayer?.config);
  const rows = docs.flatMap((doc) => collectOccurrenceRows(doc, form, ignoredCfg));
  const itemFormById = new Map();
  for (const v of Object.values(vocabularies)) {
    for (const it of v.items || []) itemFormById.set(it.id, it.form);
  }
  return { rows, docs, itemFormById };
}

// Whether a word is in `doc` as the preview's row had it: the analysis it
// carries, machine work included (collectOccurrenceRows' `shownSignature`), and
// the one it can lend (`signature`), which a machine analysis has once somebody
// accepted it, unchanged in what it says.
const asPreviewed = (doc, r) => {
  const token = doc.tokenLookup?.get(r.id);
  const now = (options) => {
    const analysis = extractAnalysis(token, options);
    return analysis ? analysisSignature(analysis) : null;
  };
  return !!token && now({ machine: true }) === r.shownSignature && now() === r.signature;
};

// Apply one analysis to the selected occurrences, document by document, all
// under one operation, each document's writes carrying the version the
// preview read (the document's own, `doc.raw.version`, as it stood when the
// plan was made). A document changed since then is read again (the refusal
// reads it, and so does a check of its version before the first write, since
// a run over unanalyzed words has nothing to strip and so no versioned write
// before it reads the document itself). Its occurrences whose analysis is no
// longer the one the preview showed are skipped, and the rest re-analyzed at
// the version just read. A document refused again has the rest of them
// skipped. A document whose mutation fails otherwise stops the run (its error
// has already been surfaced through doc.onError). What was written before a
// refusal or a failure stays, earlier in the document too, and is counted as
// changed. Returns { changed, skipped,
// failedDoc }.
export async function applyReanalyze(
  client,
  { rows, docs },
  { analysis, label, onError, onProgress },
) {
  const docById = new Map(docs.map((d) => [d.id, d]));
  let changed = 0;
  let skipped = 0;
  let failedDoc = null;
  await writeAcrossDocuments(client, label, 'reanalyze', async () => {
    const byDoc = rowsByDoc(rows);
    let at = 0;
    for (const [docId, docRows] of byDoc) {
      onProgress?.((at += 1), byDoc.size);
      const doc = docById.get(docId);
      if (!doc) continue;
      // A refusal because the document changed is this run's to handle, and
      // not an error to show.
      let refused = false;
      doc.onError = (msg, err, ...rest) => {
        if (err && isChangedElsewhere(err)) {
          refused = true;
          return;
        }
        onError?.(msg, err, ...rest);
      };
      // The words written here, whatever comes after them.
      const landed = new Set();
      const onLanded = (ids) => ids.forEach((id) => landed.add(id));
      const replace = (targets) =>
        atVersion(client, docId, doc.raw?.version, () =>
          doc.bulkReplaceAnalyses(
            targets.map((r) => ({ wordTokenId: r.id, analysis })),
            { onLanded },
          ),
        );
      // A read that failed after an earlier document landed stops the run and
      // says so. With nothing written, its error is thrown.
      const stopAt = (e) => {
        if (!changed) throw e;
        onError?.(humanizeError(e), e);
        failedDoc = doc.document?.name || docId;
      };
      let targets = docRows;
      let n;
      let head;
      try {
        head = await client.documents.get(docId);
      } catch (e) {
        if (unreadable(e)) {
          skipped += docRows.length;
          continue;
        }
        stopAt(e);
        break;
      }
      if (head?.version !== doc.raw?.version) {
        try {
          await doc.reload();
        } catch (e) {
          stopAt(e);
          break;
        }
        refused = true;
        n = false;
      } else {
        n = await replace(targets);
      }
      if (n === false && refused) {
        const left = docRows.filter((r) => !landed.has(r.id));
        targets = left.filter((r) => asPreviewed(doc, r));
        skipped += left.length - targets.length;
        refused = false;
        n = targets.length ? await replace(targets) : 0;
        if (n === false && refused) {
          skipped += targets.filter((r) => !landed.has(r.id)).length;
          n = 0;
        }
      }
      changed += landed.size;
      if (n === false) {
        failedDoc = doc.document?.name || docId;
        break;
      }
    }
  });
  return { changed, skipped, failedDoc };
}

// ---- merge ------------------------------------------------------------------

// How many links the losing entries have, and in how many documents, for the
// preview's summary: { links, docs, duplicates }. A link over several words
// (a multi-word expression) is one link, as the server counts the links it
// moves. Only documents this person can read are counted, and the merge
// moves the links in the others too. The merge itself reads the links when
// it runs, so this is a count, not a plan.
//
// `duplicates` is how many of those links the merge drops instead of moving,
// by the server's rule: a link on words the survivor, or another link moved
// before it, is already linked to. Links on the same words are in the same
// document, so every duplicate among the links counted here is counted
// here. Zero without a `survivorId`.
export async function planMerge(client, vocabId, loserIds, survivorId = null) {
  // Each link of `itemId` this person can read: link id to its document and
  // the key of the words it is on.
  const linksOf = async (itemId) => {
    const r = await client.query({
      where: [
        ['vocab', '?v', { layer: vocabId }],
        ['=', '?v.id', itemId],
        ['link-item', '?l', '?v'],
        ['link-token', '?l', '?t'],
        ['token', '?t', { doc: { var: '?d' } }],
      ],
      return: { group: ['?d', '?l', '?t'], aggregates: [['count']] },
    });
    const byLink = new Map();
    for (const [docId, linkId, tokenId] of r?.results || []) {
      const id = String(linkId);
      if (!byLink.has(id)) byLink.set(id, { doc: String(docId), tokens: [] });
      byLink.get(id).tokens.push(String(tokenId));
    }
    return [...byLink].map(([id, { doc, tokens }]) => ({
      id,
      doc,
      key: `${doc}\u0000${tokens.sort().join('\u0000')}`,
    }));
  };
  const links = new Map();
  for (const itemId of loserIds) {
    for (const l of await linksOf(itemId)) links.set(l.id, l);
  }
  let duplicates = 0;
  if (survivorId != null && links.size) {
    const seen = new Set((await linksOf(survivorId)).map((l) => l.key));
    for (const { key } of links.values()) {
      if (seen.has(key)) duplicates += 1;
      else seen.add(key);
    }
  }
  const docs = new Set([...links.values()].map((l) => l.doc));
  return { links: links.size, docs: docs.size, duplicates };
}

// Repoint every entry that referred to a loser (a dictionary's senses and
// reference fields, see planMergeRefs), then merge: the server moves every
// link of the losers to the survivor, the ones made after the preview
// included, drops a link on words the survivor already has, and deletes the
// losers. One batch, so a refusal leaves everything as it was, and a repeated
// merge changes nothing. `refUpdates` is `[{id, metadata}]` where the
// metadata is a list of metadata ops, as `metadataUpdates` builds it from
// planMergeRefs' whole maps. Returns what the server did.
export async function applyMerge(client, { refUpdates = [] }, { survivorId, loserIds, label }) {
  let merged = null;
  await writeAcrossDocuments(client, label, 'merge', async () => {
    const results = await client.batched(async (b) => {
      for (const part of chunk(refUpdates)) b.vocabItems.bulkUpdate(part);
      b.vocabItems.merge(survivorId, loserIds);
    });
    merged = results.at(-1)?.body ?? null;
  });
  return {
    linksMoved: merged?.moved ?? 0,
    duplicatesRemoved: merged?.duplicates ?? 0,
    entriesRemoved: merged?.removed?.length ?? 0,
    // The survivor can be in here too, when its own parent was one of the
    // losers. It does not point at itself, so it is not counted.
    entriesRepointed: refUpdates.filter((p) => p.id !== survivorId).length,
  };
}
