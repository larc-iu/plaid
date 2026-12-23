// Pure planning for the project Bulk Edit tab. Everything here takes derived
// IgtDocuments (or plain vocab tables) and returns rows the UI can show as a
// checkbox-per-match preview and the runner can turn into writes. No client,
// no React.
//
// The operations, and what their rows are:
//   respell    — word tokens whose surface form changes under a substitution
//                (plus the morpheme forms and lexicon entries that should
//                follow the respelling);
//   field      — matches of a search pattern whose value in one field (or
//                whose form, for a morpheme) changes;
//   reanalyze  — every occurrence of one word form, with its current analysis,
//                so one analysis can be applied to all of them;
//   merge      — lexicon entries folded into one survivor (no rows here: the
//                server moves the links);
//   sheet      — field values read from a hits spreadsheet (sheetPlan.js).
//
// A field's matches are the server's answer to a pattern (src/search), and
// nothing here matches them again: buildChange only says what each value
// becomes. Respell's documents come from the server's search and its rows
// from buildReplacer in the browser. `contains` is a case-insensitive
// literal, `exact` is whole-value equality (canonically equivalent text is
// equal), `regex` is a Java pattern with $1-style groups in the replacement,
// and both sides read it through translatePattern (plaid-ui
// domain/javaRegex.js), so they match the same values.

import { cpSlice, entryForm, sameStoredValue } from '@larc-iu/plaid-client';
import { extractAnalysis, analysisSignature } from '../../../domain/analysisMemory.js';
import { morphemeJoiner } from '../../../domain/affixMarkers.js';
import { jointTypes, piecesInOrder, slotPieces } from '../../../domain/wordPieces.js';
import {
  PIECE_SEPARATOR,
  pieceGapsOf,
  piecesOfForm,
  separatorsIn,
} from '../../../../../plaid-ui/src/domain/pieces.js';
import { morphemeGlossReading } from '../../../domain/tagsets.js';
import { isZeroMorph } from '../../../domain/zeroMorph.js';
import { RESPELL_UNCHANGED, respellIgnoredRule, respellRefusal } from '../../../domain/respell.js';
import { buildReplacer } from '../../../domain/replacer.js';
import { msg, t } from '@ui/lib/i18n.js';

export const OPERATIONS = [
  {
    id: 'respell',
    label: msg('Respell words'),
    blurb: msg('Change the spelling of words across every document, keeping their analyses.'),
  },
  {
    id: 'field',
    label: msg('Replace in a field'),
    blurb: msg('Replace, set or clear the values of one field wherever a search pattern matches.'),
  },
  {
    id: 'reanalyze',
    label: msg('Re-analyze a word'),
    blurb: msg('Give every occurrence of a word the same segmentation, glosses, and links.'),
  },
  {
    id: 'merge',
    label: msg('Merge lexicon entries'),
    blurb: msg('Fold duplicate entries into one. Every linked word or morpheme follows.'),
  },
  {
    id: 'sheet',
    label: msg('Update from a spreadsheet'),
    blurb: msg(
      'Write values from a downloaded hits file back to those words, morphemes or sentences.',
    ),
  },
];

export { buildReplacer };

const morphFormOf = (m) => {
  const meta = m?.metadata;
  if (meta && Object.prototype.hasOwnProperty.call(meta, 'form')) return meta.form ?? '';
  return m?.content ?? '';
};

// Does this morpheme carry its OWN form (set away from the word's surface), as
// opposed to deriving it from the baseline? Only own forms need rewriting
// when the baseline is respelled: a derived form follows the text for free.
const hasOwnForm = (m) =>
  !!m?.metadata && Object.prototype.hasOwnProperty.call(m.metadata, 'form') && m.metadata.form;

// A form a replacement empties (nothing left, or only spaces). A word, a
// morpheme form and a lexicon entry cannot be spelled with nothing: a word
// replaced by nothing is deleted with its whole analysis, and an entry always
// has a form. A row that would write one is shown and never written, as the
// vocabulary's own Replace does (planVocabReplace).
export const blank = (s) => (s ?? '').trim() === '';

const inNfc = (s) => s.normalize('NFC');
const anyCase = (s) => inNfc(s).toLowerCase();
const joined = (forms) => forms.filter((f) => !isZeroMorph(f)).join('');

// Whether morpheme `forms` that spell `word` would, as `respelled`, no longer
// spell `next`. A zero morph spells nothing. Forms that spell the word but for
// capitals ("kata" and "ka" in "Kataka") are asked the same of the new one.
const misspells = (forms, word, respelled, next) => {
  const read = [inNfc, anyCase].find((as) => as(joined(forms)) === as(word));
  return !!read && read(joined(respelled)) !== read(next);
};

// A morpheme's form under `apply`, piece by piece, or null when that changes
// none of them.
const formUnder = (metadata, apply) => {
  const pieces = piecesOfForm(metadata?.form, pieceGapsOf(metadata));
  const next = pieces.map(apply);
  return next.every((x) => x == null)
    ? null
    : pieces.map((x, i) => next[i] ?? x).join(PIECE_SEPARATOR);
};

// Whether a morpheme in several pieces has another number of them as `next`
// (null for no change), or one with nothing left of it. Its gap list counts
// the "_" of its form.
const changesPieces = (metadata, next) => {
  const gaps = pieceGapsOf(metadata);
  return (
    next != null &&
    !!gaps &&
    (separatorsIn(next) !== separatorsIn(metadata.form) || piecesOfForm(next, gaps).some(blank))
  );
};

const sentenceContext = (doc, s, idx, marks) => ({
  docId: doc.id,
  docName: doc.document?.name || '(untitled)',
  sentenceId: s.id,
  sentenceIndex: idx,
  text: cpSlice(doc.body || '', s.begin, s.end),
  marks: marks.map((m) => ({ begin: m.begin - s.begin, end: m.end - s.begin })),
  hitBegin: marks.length ? marks[0].begin : null,
});

// ---- respell -----------------------------------------------------------------

// Word tokens in `doc` whose surface changes under `apply`. Each row carries
// the code-point extent (for the text replace op), the morpheme forms that
// should be rewritten alongside (`morphemes`: own forms only, and only where
// the same substitution changes them), and the full morpheme chain for
// display (`chain`, null when the word is a single derived morpheme, i.e. the
// chain IS the word): [{ joiner, own, old, new }], where a derived morpheme
// follows the baseline (its `new` is the word's) and an own form gets its own
// rewrite or stays put. A row whose word the substitution empties is
// `invalid: 'empty'`, one whose new spelling the Analyze grid's Respell box
// refuses (a space, a leading combining mark, an ignored token:
// respellRefusal) is `invalid: 'refused'` with that `refusal`, and one that
// empties an own morpheme form carries `emptiesForm`, which bars it only while
// morpheme forms are respelled too (respellBarred). One whose own forms spell
// the word and, respelled, would not spell the new one (`^k` matches at every
// form's start, a change across two forms in neither) keeps its forms as they
// are and is `keepsForms`.
export function collectRespellRows(doc, apply) {
  const rows = [];
  const textId = doc.layerInfo.primaryTextLayer?.text?.id;
  if (!textId) return rows;
  const ignored = respellIgnoredRule(doc.layerInfo);
  const barred = (old, next) => {
    if (blank(next)) return { invalid: 'empty' };
    const refusal = respellRefusal(old, next, ignored);
    return refusal && refusal !== RESPELL_UNCHANGED ? { invalid: 'refused', refusal } : {};
  };
  // The segments a respelled word lies in, whose text it changes: Apply
  // stamps them as a Baseline save does (applyRespell).
  const segments = doc.layerInfo.alignmentTokenLayer?.tokens || [];
  (doc.sentences || []).forEach((s, idx) => {
    for (const tok of s.tokens || []) {
      const next = apply(tok.content);
      if (next == null) continue;
      const morphemes = [];
      const chain = [];
      const ms = tok.morphemes || [];
      // The forms as they spell the word: a morpheme in several pieces is
      // respelled piece by piece, each where it is said.
      const said = piecesInOrder(ms);
      const own = ms.length > 0 && ms.every(hasOwnForm) ? said.map((p) => p.text) : null;
      const keepsForms =
        !!own &&
        own.some((f) => apply(f) != null) &&
        (misspells(
          own,
          tok.content,
          own.map((f) => apply(f) ?? f),
          next,
        ) ||
          ms.some((m) => changesPieces(m.metadata, formUnder(m.metadata, apply))));
      ms.forEach((m) => {
        const nf = hasOwnForm(m) && !keepsForms ? formUnder(m.metadata, apply) : null;
        if (nf != null)
          morphemes.push({ id: m.id, old: m.metadata.form, new: nf, metadata: m.metadata });
      });
      said.forEach((p, i) => {
        const joiner = i > 0 ? morphemeJoiner(...jointTypes(said[i - 1], p)) : '';
        if (hasOwnForm(p.m)) {
          const nf = keepsForms ? null : apply(p.text);
          chain.push({ joiner, own: true, old: p.text, new: nf ?? p.text });
        } else {
          chain.push({ joiner, own: false, old: tok.content, new: next });
        }
      });
      rows.push({
        id: tok.id,
        kind: 'word',
        textId,
        begin: tok.begin,
        end: tok.end,
        old: tok.content,
        new: next,
        morphemes,
        segments: segments
          .filter((g) => g.begin < tok.end && g.end > tok.begin)
          .map((g) => ({ id: g.id, begin: g.begin, end: g.end, metadata: g.metadata })),
        chain: chain.length > 1 || chain.some((c) => c.own) ? chain : null,
        ...barred(tok.content, next),
        ...(morphemes.some((m) => blank(m.new)) ? { emptiesForm: true } : {}),
        ...(keepsForms ? { keepsForms: true } : {}),
        ...sentenceContext(doc, s, idx, [{ begin: tok.begin, end: tok.end }]),
      });
    }
  });
  return rows;
}

// A respell row that is never written: its word would be emptied, or, with
// morpheme forms respelled too, one of its own forms would.
export const respellBarred = (row, includeMorphemes) =>
  !!row.invalid || (includeMorphemes && !!row.emptiesForm);

// The morpheme chain of a respell row as before/after strings, honoring the
// "also respell morpheme forms" choice (with it off, own forms keep their
// spelling while derived ones still follow the word).
export function chainText(chain, includeMorphemes) {
  const join = (pick) => chain.map((c) => c.joiner + pick(c)).join('');
  return {
    old: join((c) => c.old),
    new: join((c) => (c.own && !includeMorphemes ? c.old : c.new)),
  };
}

// Lexicon entries whose form changes under `apply`. `vocabularies` is the
// { [vocabId]: { id, name, items } } table IgtDocument uses. The new form is
// the one an entry stores (entryForm, no outer spaces), and a row of an untyped
// entry whose markers name a type carries it as `morphType`. An entry stored as
// it would be written is no row.
export function collectLexiconRows(vocabularies, apply, canRespellIn = () => true) {
  const rows = [];
  for (const vocab of Object.values(vocabularies || {})) {
    // Renaming an entry needs its vocabulary's maintainer. The entries of
    // another's vocabulary are still listed, as a match nobody here can apply.
    const locked = !canRespellIn(vocab);
    for (const it of vocab.items || []) {
      const respelled = apply(it.form);
      if (respelled == null) continue;
      // Stored without outer spaces and without affix or clitic markers, which
      // type an untyped entry.
      const own = it.metadata?.morphType ?? null;
      const read = blank(respelled)
        ? { form: respelled, morphType: own }
        : entryForm(own, respelled.trim());
      const next = read.form;
      if (next === it.form && read.morphType === own) continue;
      rows.push({
        id: it.id,
        kind: 'lexicon',
        vocabId: vocab.id,
        vocabName: vocab.name,
        old: it.form,
        new: next,
        ...(read.morphType !== own ? { morphType: read.morphType } : {}),
        ...(blank(next) ? { invalid: 'empty' } : {}),
        ...(locked ? { locked: true } : {}),
      });
    }
  }
  return rows;
}

// Text edit directives for one text's selected respell rows, shared with
// the Analyze grid's Respell (domain/respell.js).
export { respellOps } from '../../../domain/respell.js';

// ---- field ------------------------------------------------------------------

/** The ways a field's values change. */
export const CHANGE_ACTIONS = [
  { id: 'replace', label: msg('Replace text') },
  { id: 'set', label: msg('Set the whole value') },
  { id: 'clear', label: msg('Clear the value') },
];

/**
 * One change of a field's values: { action, apply, error }. `apply(value)` is
 * the value after, or null when it does not change. An empty value is '', and
 * only `set` gives it one. A replacement that cannot be used has its `error`.
 */
export function buildChange({ action, find, matchType, repl, value }) {
  if (action === 'set')
    return {
      action,
      apply: (v) => (blank(value) || sameStoredValue(v, value) ? null : value),
      error: null,
    };
  if (action === 'clear') return { action, apply: (v) => (v === '' ? null : ''), error: null };
  return { action, ...buildReplacer(find, matchType, repl) };
}

/**
 * The name `target`'s field has in `doc`, which its annotations are under. The
 * target was read when the page opened, and a field can be renamed since.
 */
export const fieldNameIn = (doc, target) =>
  doc.layerInfo?.spanLayers?.[target.scope]?.find((l) => l.id === target.layerId)?.name ??
  target.field;

// How a morpheme's new gloss is read under a tagset (morphemeGlossReading),
// with the word's other glosses as this change leaves them.
const glossReadingAfter = (morphemes, m, field, change, ids) =>
  morphemeGlossReading(
    morphemes.map((x) => {
      const old = x.annotations?.[field]?.value ?? '';
      return {
        morphType: x.morphType,
        form: morphFormOf(x),
        gloss: ids.has(x.id) ? (change.apply(old) ?? old) : old,
      };
    }),
    morphemes.indexOf(m),
  );

// The matches of `doc` (`ids`, token ids found by the pattern) whose value
// changes, one row each. `target` is a Search-tab domain: { kind: 'span',
// layerId, scope, field } or { kind: 'morpheme' } (morpheme forms live in
// token metadata). A row is of the annotation (`kind: 'span'`, under the
// span's id), of a token that has none (`kind: 'create'`, under the token's
// id) or of a morpheme's form (`kind: 'morphForm'`).
//
// A morpheme's gloss carries the `reading` its new value is checked by
// (readingTagset). An annotation left with nothing is cleared (the runner
// deletes it, since an annotation is never stored as ''), and a morpheme form
// left with nothing is `invalid: 'empty'`. A form in several pieces that
// would have more or fewer of them, or an empty one, is `invalid: 'pieces'`.
export function collectFieldRows(doc, target, change, ids) {
  const rows = [];
  const field = fieldNameIn(doc, target);
  const push = (s, idx, old, marks, ofEntity) => {
    const next = change.apply(old);
    if (next == null) return;
    rows.push({ old, new: next, ...ofEntity(next), ...sentenceContext(doc, s, idx, marks) });
  };
  const annotation = (s, idx, entity, marks, context) => {
    const span = entity.annotations?.[field];
    push(s, idx, span?.value ?? '', marks, () => ({
      ...(span?.id
        ? // What the write's provenance stamp is read from (applyField).
          { id: span.id, kind: 'span', metadata: span.metadata ?? null }
        : { id: entity.id, kind: 'create', layerId: target.layerId, metadata: null }),
      ...context?.(),
    }));
  };
  // A morpheme with no form of its own is spelled as its word when it is alone
  // in it, and beside others it has no form yet. Text inside the word's
  // spelling belongs to Respell, so replacing it is barred (`invalid:
  // 'formless'`). Set gives the morpheme a form, as typing one does.
  const form = (s, idx, token, m, marks) => {
    const own = hasOwnForm(m);
    const old = own ? m.metadata.form : token.morphemes.length === 1 ? morphFormOf(m) : '';
    push(s, idx, old, marks, (next) => ({
      id: m.id,
      kind: 'morphForm',
      metadata: m.metadata ?? null,
      word: token.content,
      ...(!own && change.action !== 'set'
        ? { invalid: 'formless' }
        : blank(next)
          ? { invalid: 'empty' }
          : changesPieces(m.metadata, next)
            ? { invalid: 'pieces' }
            : {}),
    }));
  };
  (doc.sentences || []).forEach((s, idx) => {
    if (ids.has(s.id)) annotation(s, idx, s, []);
    for (const tok of s.tokens || []) {
      const mark = [{ begin: tok.begin, end: tok.end }];
      if (ids.has(tok.id)) annotation(s, idx, tok, mark, () => ({ word: tok.content }));
      for (const m of tok.morphemes || []) {
        if (!ids.has(m.id)) continue;
        if (target.kind === 'morpheme') form(s, idx, tok, m, mark);
        else
          annotation(s, idx, m, mark, () => ({
            word: tok.content,
            morpheme: morphFormOf(m),
            reading: glossReadingAfter(tok.morphemes, m, field, change, ids),
          }));
      }
    }
  });
  return rows;
}

/** How many of `ids` the document does not show: morphemes on ignored tokens. */
export function countHidden(doc, ids) {
  let shown = 0;
  const see = (x) => {
    if (ids.has(x.id)) shown += 1;
  };
  for (const s of doc.sentences || []) {
    see(s);
    for (const tok of s.tokens || []) {
      see(tok);
      (tok.morphemes || []).forEach(see);
    }
  }
  return ids.size - shown;
}

// ---- reanalyze ----------------------------------------------------------------

// Every occurrence of `form` (exact, with canonically equivalent text the
// same text, as the server's search reads it) in `doc`, with the analysis it
// can lend (null when unanalyzed or pure-machine) and that analysis's
// signature, so identical analyses can be tallied and compared. `shown` is the
// analysis it carries, machine work included, null only when it has none, and
// `shownSignature` that one's signature.
export function collectOccurrenceRows(doc, form, ignoredCfg = null) {
  const rows = [];
  const wanted = form.normalize('NFC');
  (doc.sentences || []).forEach((s, idx) => {
    for (const tok of s.tokens || []) {
      if ((tok.content ?? '').normalize('NFC') !== wanted) continue;
      const analysis = extractAnalysis(tok);
      const carried = extractAnalysis(tok, { machine: true });
      rows.push({
        id: tok.id,
        kind: 'word',
        analysis,
        signature: analysis ? analysisSignature(analysis) : null,
        shown: carried,
        shownSignature: carried ? analysisSignature(carried) : null,
        ...sentenceContext(doc, s, idx, [{ begin: tok.begin, end: tok.end }]),
      });
    }
  });
  // ignoredCfg is accepted for symmetry with the other collectors; punctuation
  // can't be a target form in practice, so no filtering is needed here.
  void ignoredCfg;
  return rows;
}

// The distinct analyses among occurrence rows, most common first:
// [{ signature, analysis, count }]. Unanalyzed occurrences aren't candidates.
export function tallyCandidates(rows) {
  const bySig = new Map();
  for (const r of rows) {
    if (!r.signature) continue;
    const e = bySig.get(r.signature);
    if (e) e.count += 1;
    else bySig.set(r.signature, { signature: r.signature, analysis: r.analysis, count: 1 });
  }
  return [...bySig.values()].sort((a, b) => b.count - a.count);
}

// A one-line rendering of an analysis for the candidate picker:
// forms, then each morpheme field aligned with them, then word fields.
//   ka-ra · go-PST · Word POS: V · links: ka, ra
//
// `shown` words it for the screen. Without it the label is the audit label's
// English, which is stored.
export function analysisLabel(analysis, itemFormById = new Map(), shown = false) {
  if (!analysis) return shown ? t('(unanalyzed)') : '(unanalyzed)'; // i18n-ignore: the audit label's form, stored
  const ms = analysis.morphemes || [];
  const parts = [];
  const said = slotPieces(ms);
  parts.push(said.map((p) => p.text).join('-') || '∅');
  const fieldNames = new Set();
  ms.forEach((m) => Object.keys(m.fields || {}).forEach((k) => fieldNames.add(k)));
  for (const name of fieldNames) {
    parts.push(`${name}: ${said.map(({ m }) => m.fields?.[name] ?? '').join('-')}`);
  }
  for (const [name, value] of Object.entries(analysis.word?.fields || {})) {
    parts.push(`${name}: ${value}`);
  }
  const links = [
    ...(analysis.word?.vocabItemId ? [analysis.word.vocabItemId] : []),
    ...ms.map((m) => m.vocabItemId).filter(Boolean),
  ].map((id) => itemFormById.get(id) ?? '?');
  if (links.length)
    parts.push(
      shown ? t('links: {forms}', { forms: links.join(', ') }) : `links: ${links.join(', ')}`, // i18n-ignore: the audit label's form, stored
    );
  return parts.join(' · ');
}

// ---- shared -----------------------------------------------------------------

// Group rows by document, preserving first-seen document order and sentence
// order within a document.
export function groupByDoc(rows) {
  const groups = new Map();
  for (const r of rows) {
    let g = groups.get(r.docId);
    if (!g) groups.set(r.docId, (g = { docId: r.docId, docName: r.docName, rows: [] }));
    g.rows.push(r);
  }
  for (const g of groups.values()) {
    g.rows.sort(
      (a, b) => a.sentenceIndex - b.sentenceIndex || (a.hitBegin ?? 0) - (b.hitBegin ?? 0),
    );
  }
  return [...groups.values()];
}

// The per-project row shape AnalysisCard needs, derived from IGT layer info
// once by the caller: which annotation rows exist at each scope, whether the
// morpheme chain shows, and whether forms carry a lexicon-link line.
export const cardRowsFor = (layerInfo, project) => ({
  wordFields: (layerInfo.spanLayers?.word || []).map((l) => l.name),
  morphFields: (layerInfo.spanLayers?.morpheme || []).map((l) => l.name),
  hasMorphemes: !!layerInfo.morphemeTokenLayer,
  hasVocabs: (project?.vocabs || []).length > 0,
});
