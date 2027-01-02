// Mutation mixin: time-alignment operations (create/edit/delete alignment,
// align existing baseline text, resize alignment bounds). See IgtDocument.js
// for the `this` API.
//
// Alignment tokens live on a separate `:non-overlapping` token layer; each
// has a character range `[begin, end)` plus `{timeBegin, timeEnd}` metadata
// linking audio/video time to text. Editing the alignment's text also edits
// the body, which triggers the server's text-edit cascade. That cascade is
// mirrored locally (../textEdits.js) so create/edit/delete patch the document
// before the request goes out, a new segment under a pending id: a refetch
// grows with the document and was the lag between Enter and the row
// appearing. A create still falls back to a reload when the server's answer
// lacks the ids, and `_queueWrite` reloads on any failure.
//
// Offsets (token begin/end, text-edit op index/value) are Unicode CODE POINTS,
// so measurement and slicing use cpLength/cpSlice, not the UTF-16
// `.length`/`.substring`/`.indexOf` (which mis-place tokens around astral text).
//
// Every write that changes a segment's text (a new segment, an edited one, a
// segment deleted with its text) goes with `base`, the digest the server gave
// for exactly the body its positions were worked out on. The server refuses it
// with 409 when the body is another one now, and the send then reads the
// document and goes by the segment alone: when the segment is still there and
// still holds the text the edit was made over, the change was elsewhere, and
// the same edit is made again at the segment's place now and sent once more.
// Otherwise nothing is sent and the write is refused with 409 and
// `conflict: { stored, mine }`, which the transcript row shows (Luke's ruling
// Q1). A new segment and a segment deleted with its text go on the raw op
// form. An edit of a segment's text goes as the edits typed in its row, at
// the caret (`editAlignment`), and the segment, which keeps its id, is set
// over its new text in the same batch.
//
// The text a new segment or a row edit adds gets the words of the project's
// "Tokenize new text", as a Baseline save's does: the text write names the
// word layer (`tokenizeLayerOf`), the server makes them, and they are shown
// from its answer.

import { formatTime } from '../media/formatTime.js';
import {
  applyTextOps,
  composeText,
  composeTextEdits,
  cpLength,
  cpSlice,
  gapsToOps,
  mergeMetadata,
  metadataOps,
  createdId,
  createdIds,
  wasReplayed,
  PROVENANCE_KEYS,
} from '@larc-iu/plaid-client';
import { pendingId, settledId } from '@ui/domain/pendingIds.js';
import {
  isChangedElsewhere,
  isKeyReused,
  isUnknownOutcome,
  isUnreachable,
} from '@ui/lib/errors.js';
import { inferEdit, removedStretches } from '@ui/lib/editLog.js';
import { applyReshape } from '@ui/domain/textReshape.js';
import {
  applyGapsLocally,
  applyInsertToTokens,
  applyTextEditsLocally,
  compensatePartition,
  leadingMarks,
  removeTokensLocally,
} from '../textEdits.js';
import { newSegmentSentenceCuts, sentenceOfSegment } from '../segments.js';
import { reshapeVocabLinks, tokenizeLayerOf, wordValues } from './document.js';
import { getIgtLayerInfo } from '../layerInfo.js';
import { isTokenIgnored, readIgnoredTokens } from '../igtConfig.js';
import { MIN_SEGMENT, overlapProblem, rangeProblem, timesToStore } from '../alignmentTimes.js';
import {
  deletedSegmentTimes,
  segmentTimeChanges,
  sendWordTimes,
  showWordTimes,
} from '../wordTimes.js';
import { allAsLabelled, asLabelled, placeholderSpeakers } from '../placeholderSpeakers.js';
import { notSetUp } from '@ui/domain/setupGuard.js';
import { t, msg } from '@ui/lib/i18n.js';
import {
  countSplitLoss,
  countTextDeleteLoss,
  dropRelations,
  holdsPersonsWork,
  lossWithin,
} from '@ui/domain/annotationLoss.js';
import {
  newHalfMetadata,
  newHalfOps,
  survivingProvenance,
  survivorPatch,
} from '../tokenReshape.js';
import { withJoinedWordLoss, wordsJoinedBySave } from '../annotationLoss.js';
import { soleForms } from '../soleMorphemeForms.js';
import { reparentSpans, reparentVocabLinks } from './reparent.js';
import { sendSentenceSplits } from './sentences.js';

// What the Baseline tab's question counts as a token's own content
// (baselineLossSentence): a person's work on any token but a sentence or a
// segment, which are named apart.
const personsWorkOn = (info) => {
  const held = new Set([info.sentenceTokenLayer?.id, info.alignmentTokenLayer?.id].filter(Boolean));
  return (tok, layerId) => !held.has(layerId) && holdsPersonsWork(tok);
};

// Two ranges [a, b) and [c, d) overlap iff a < d && b > c.
const findOverlappingAlignment = (tokens, begin, end, excludeId = null) =>
  (tokens || []).find((tok) => tok.id !== excludeId && tok.begin < end && tok.end > begin) || null;

const sortByBegin = (a, b) => a.begin - b.begin;

// Add a freshly created alignment token to the local layer, in begin order.
const pushAlignmentToken = (infoNext, token) => {
  const layer = infoNext.alignmentTokenLayer;
  if (!layer) return;
  if (!Array.isArray(layer.tokens)) layer.tokens = [];
  layer.tokens.push(token);
  layer.tokens.sort(sortByBegin);
};

// The sentence cuts a new segment's write makes (`newSegmentSentenceCuts`),
// shown on the sentences as its insert left them, each as the server makes
// it: the sentence cut keeps its id and what is on it, on the piece after the
// cut with `keep: 'right'`, else on the piece before. The other piece is new
// under the cut's id. It holds only the text the person typed, and a
// sentence a person makes carries no mark: `cut.metadata` is null, and the
// batch deletes whatever provenance the server copied onto it
// (`newHalfOps`). A cut whose sentence is not there to cut is left out: the
// server refuses the write, and the document is read again.
const showSentenceCuts = (infoNext, textId, cuts) => {
  const layer = infoNext.sentenceTokenLayer;
  if (!cuts.length || !Array.isArray(layer?.tokens)) return;
  for (const cut of cuts) {
    const hit = layer.tokens.find(
      (tok) => settledId(tok.id) === settledId(cut.of) && tok.begin < cut.at && cut.at < tok.end,
    );
    if (!hit) continue;
    const piece = {
      id: cut.id,
      text: textId,
      ...(cut.keep ? { begin: hit.begin, end: cut.at } : { begin: cut.at, end: hit.end }),
      metadata: { ...(cut.metadata || {}) },
    };
    if (cut.keep) hit.begin = cut.at;
    else hit.end = cut.at;
    layer.tokens.push(piece);
  }
  layer.tokens.sort(sortByBegin);
};

// Alignment-token metadata: the time bounds plus an optional speaker label
// (diarization). A blank speaker is omitted so we never persist an empty key.
const alignmentMeta = (timeBegin, timeEnd, speaker) => {
  const meta = { timeBegin, timeEnd };
  const s = (speaker || '').trim();
  if (s) meta.speaker = s;
  return meta;
};

// Why a segment with these times and this speaker may not be stored, by the
// cross-talk rule (alignmentTimes.js), or null. `existing` is the segment as
// stored when the write changes one: an overlap it already had is not counted.
// `labelling`, for a new segment: an unlabelled one is given a placeholder
// speaker where it overlaps (placeholderSpeakers.js), so only the same
// speaker refuses.
const crossTalkProblem = (
  info,
  { timeBegin, timeEnd, speaker },
  existing = null,
  { labelling = false } = {},
) => {
  const tokens = info.alignmentTokenLayer?.tokens || [];
  const candidate = {
    id: existing?.id ?? null,
    metadata: alignmentMeta(timeBegin, timeEnd, speaker),
  };
  return labelling
    ? overlapProblem(allAsLabelled(tokens), asLabelled(candidate), { format: formatTime })
    : overlapProblem(tokens, candidate, { was: existing, format: formatTime });
};

// The placeholder speakers a write gives (placeholderSpeakers.js), on the
// segments as it leaves them: `tokens` with `changed` put in, each by id (a
// new one under an id of its own), for the overlaps the changed ones are in.
// `Map<id, label>`.
const NEW_SEGMENT = Symbol('new segment');
const placeholdersAfter = (tokens, changed) => {
  const byId = new Map(changed.map((tok) => [tok.id, tok]));
  const after = (tokens || []).map((tok) => byId.get(tok.id) ?? tok);
  for (const tok of changed) if (!(tokens || []).some((o) => o.id === tok.id)) after.push(tok);
  return placeholderSpeakers(after, [...byId.keys()]);
};

// The placeholders for segments other than the one a write is about, shown
// and sent with it. Only the speaker is written: the label is a stand-in, and
// the segment is left as its maker made it.
const showPlaceholders = (infoNext, labels) => {
  for (const tok of infoNext.alignmentTokenLayer?.tokens || []) {
    const label = labels.get(tok.id);
    if (label) tok.metadata = mergeMetadata(tok.metadata, { speaker: label });
  }
};
const sendPlaceholders = (b, labels) => {
  for (const [id, label] of labels) {
    b.tokens.patchMetadata(settledId(id), metadataOps({ speaker: label }));
  }
};
const without = (labels, id) => new Map([...labels].filter(([k]) => k !== id));
const sameLabels = (a, b) =>
  a.size === b.size && [...a].every(([id, label]) => b.get(id) === label);

// The time-order rule, the one copy: text order follows the order segments
// start in. A segment starting at `timeBegin` lies after the text of every
// segment that starts earlier and before the text of every one that starts
// later (one starting at the same time may sit either side). This is that
// stretch: `leftBoundary` where the earlier ones' text ends, `rightBoundary`
// where the later ones' text begins, or 0 and `bodyLength` when there are none.
// Code points. `excludeId` leaves out the segment being changed.
export const alignableRange = (tokens, bodyLength, timeBegin, excludeId = null) => {
  let leftBoundary = 0;
  let rightBoundary = bodyLength;
  for (const token of tokens || []) {
    if (token.id === excludeId) continue;
    const tokenTimeBegin = token.metadata?.timeBegin || 0;
    if (tokenTimeBegin < timeBegin && token.end > leftBoundary) leftBoundary = token.end;
    if (tokenTimeBegin > timeBegin && token.begin < rightBoundary) rightBoundary = token.begin;
  }
  return { leftBoundary, rightBoundary };
};

// Whether a segment at text position `posBegin` starting at `timeBegin` breaks
// the time-order rule (`alignableRange`): 'previous' when a segment that starts
// earlier has its text after it, 'next' when one that starts later has its
// text before it, else null.
const findTemporalInversion = (tokens, posBegin, timeBegin, excludeId = null) => {
  const { leftBoundary, rightBoundary } = alignableRange(tokens, Infinity, timeBegin, excludeId);
  if (posBegin < leftBoundary) return 'previous';
  if (posBegin >= rightBoundary) return 'next';
  return null;
};

// Whether a write gives `token` another start. Only then is it asked the
// time-order rule: segments already out of order (a FLEx import's times) keep
// their text and their ends editable.
// A start a millisecond off is another start.
const startMoved = (token, timeBegin) =>
  Math.abs(timeBegin - rowValue(token.metadata, 'timeBegin')) >= 0.0005;

const bodyOf = (info) => info.primaryTextLayer?.text?.body ?? '';

// The words a text write's answer says the server made on the word layer
// ("Tokenize new text"), shown in begin order.
const pushMadeWords = (infoNext, textId, answer) => {
  const layer = infoNext.primaryTokenLayer;
  if (!layer) return;
  const have = new Set((layer.tokens || []).map((tok) => tok.id));
  const made = (answer?.reshape?.tokens ?? []).filter(
    (tok) => tok.layer === layer.id && !have.has(tok.id),
  );
  if (!made.length) return;
  if (!Array.isArray(layer.tokens)) layer.tokens = [];
  for (const tok of made) {
    layer.tokens.push({ id: tok.id, text: textId, begin: tok.begin, end: tok.end, metadata: {} });
  }
  layer.tokens.sort(sortByBegin);
};

// Where a new segment's text goes in the body, so that text order follows time
// order, the token over it, and the sentence cuts that make the text a
// sentence of its own. `sentenceIds` name the sentences the cuts make.
// `{ error }` when it cannot go anywhere, else `{ textOps, token: { begin,
// end }, cuts, seeded }` (see `_showSegmentWrite`).
const planCreate = (info, trimmed, timeBegin, sentenceIds) => {
  const existingText = bodyOf(info);
  const alignmentTokens = info.alignmentTokenLayer.tokens || [];
  const bodyLength = cpLength(existingText);

  // The new text goes right after the segments that start before it or at
  // the same time (at the front when there are none), or at the end of the
  // body when no segment starts before, after or at the same time as it.
  // Nowhere, when an earlier segment's text lies after a later one's.
  const { leftBoundary, rightBoundary } = alignableRange(alignmentTokens, bodyLength, timeBegin);
  let afterTies = leftBoundary;
  let tiedWithAny = false;
  for (const token of alignmentTokens) {
    const tied = (token.metadata?.timeBegin || 0) === timeBegin;
    if (!tied || token.end > rightBoundary) continue;
    tiedWithAny = true;
    if (token.end > afterTies) afterTies = token.end;
  }
  const unbounded = !tiedWithAny && leftBoundary === 0 && rightBoundary === bodyLength;
  const insertPosition = unbounded ? bodyLength : afterTies;
  const temporalInversion = leftBoundary > rightBoundary;

  // A space on each side the new text would touch other text, and none
  // where whitespace is there already (a line break included). Where a
  // sentence break falls there, the space is a line break (below).
  const at = Math.min(insertPosition, cpLength(existingText));
  const before = cpSlice(existingText, 0, at);
  const after = cpSlice(existingText, at);
  const spaceBefore = before && !/\s$/u.test(before) ? ' ' : '';
  const spaceAfter = after && !/^\s/u.test(after) ? ' ' : '';
  const insertedText = spaceBefore + trimmed + spaceAfter;
  const insertBegin = at;
  const tokenBegin = at + (spaceBefore ? 1 : 0);
  const tokenEnd = tokenBegin + cpLength(trimmed);

  if (temporalInversion) {
    return {
      error: t(
        'Cannot add a segment here: it would be out of time order with an existing segment. Delete that segment first.',
      ),
    };
  }
  // Overlap must be checked in POST-insert coordinates: the server's text-edit
  // cascade shifts every existing token at/after the insert point right by the
  // inserted length. Projecting first prevents a false "overlap" against a
  // temporal neighbor that the cascade moves clear (bug bash 2026-06-06: a
  // mid-insert between two single-space-separated alignments always tripped it).
  const shiftLen = cpLength(insertedText);
  const projectedTokens = alignmentTokens.map((tok) =>
    tok.begin >= insertBegin
      ? { ...tok, begin: tok.begin + shiftLen, end: tok.end + shiftLen }
      : tok,
  );
  if (findOverlappingAlignment(projectedTokens, tokenBegin, tokenEnd)) {
    return { error: t('The new segment overlaps an existing segment.') };
  }

  // The text this segment adds is a sentence of its own: the sentences as the
  // insert leaves them (textEdits.js, as the server moves them) are cut at the
  // start of the new text and at the start of the text after it
  // (`newSegmentSentenceCuts`). An empty partitioning layer is left empty by
  // the cascade, so a document with no sentence gets its partition made here,
  // the new text's sentence among it.
  const length = cpLength(insertedText);
  const marks = leadingMarks(insertedText);
  const newTextLength = cpLength(existingText) + length;
  const { cuts, sentences } = newSegmentSentenceCuts({
    sentences: compensatePartition(
      applyInsertToTokens(info.sentenceTokenLayer.tokens || [], insertBegin, length, marks),
      newTextLength,
    ),
    words: applyInsertToTokens(info.primaryTokenLayer?.tokens || [], insertBegin, length, marks),
    body: before + insertedText + after,
    segment: { begin: tokenBegin, end: tokenEnd },
    inserted: { begin: insertBegin, end: insertBegin + length },
    ids: sentenceIds,
  });
  const seeding = !(info.sentenceTokenLayer.tokens || []).length;
  // The new sentence stands on a line of its own in the baseline, as each
  // line typed or imported there is a sentence. One character either way, so
  // the offsets above hold.
  const starts = new Set(sentences.map((s) => s.begin));
  const lead = spaceBefore && starts.has(tokenBegin) ? '\n' : spaceBefore;
  const trail = spaceAfter && starts.has(tokenEnd + 1) ? '\n' : spaceAfter;
  return {
    textOps: [{ type: 'insert', index: insertBegin, value: lead + trimmed + trail }],
    token: { begin: tokenBegin, end: tokenEnd },
    cuts,
    seeded: seeding && sentences.length ? sentences : null,
  };
};

// The whitespace at the front and at the end of `text`.
const endsOf = (text) => {
  const rest = text.trimStart();
  return {
    lead: text.slice(0, text.length - rest.length),
    trail: rest.slice(rest.trimEnd().length),
  };
};

// A row's text `trimmed` with the whitespace its segment's text `over` has at
// its ends, as the segment holds it after the edit: a row keeps the line break
// a sentence's segment ends in (H17-IGT-EDIT-1).
const rowText = (over, trimmed) => {
  const { lead, trail } = endsOf(over);
  return lead + trimmed + trail;
};

// The edits that make `next` (`rowText`) of `over`, a segment's text, as gaps
// of it (plaid-client `composeTextEdits`). `edits` are the ones typed in its
// row, `{ over, gaps }` (plaid-ui's editLog), taken when they were made over
// this text and make `next` once the whitespace at its ends is `over`'s again:
// whitespace typed at the row's ends is deleted by gaps of its own, and the
// segment's own is kept. Otherwise, the one change between the two.
const rowGaps = (over, next, edits = null) => {
  if (edits?.over === over && Array.isArray(edits.gaps)) {
    const ops = gapsToOps(edits.gaps);
    const typed = applyTextOps(over, ops);
    if (typed.trim() === next.trim()) {
      const had = endsOf(typed);
      const keep = endsOf(over);
      if (had.trail !== keep.trail) {
        const at = cpLength(typed) - cpLength(had.trail);
        if (had.trail) ops.push({ type: 'delete', index: at, value: cpLength(had.trail) });
        if (keep.trail) ops.push({ type: 'insert', index: at, value: keep.trail });
      }
      if (had.lead !== keep.lead) {
        if (had.lead) ops.push({ type: 'delete', index: 0, value: cpLength(had.lead) });
        if (keep.lead) ops.push({ type: 'insert', index: 0, value: keep.lead });
      }
      return composeTextEdits(over, ops);
    }
  }
  const change = inferEdit(over, null, next, null);
  return change ? composeTextEdits(over, [change]) : [];
};

// `segment`'s text changed by `gaps` (of its text) into `next`, and the
// segment over the new text. `{ error }` when the new time or extent would
// break the order or overlap another segment, else `{ gaps }`, the edits in
// the body, `extent`, the segment's new one, and `seedLength` as `planCreate`
// has it. Text typed at the row's front or end says so (`side`), so where the
// row is written against another with no space between, the text rules give
// it to this row's word, and never to the other row's.
const planEdit = (info, segment, gaps, next, timeBegin) => {
  const alignmentTokens = info.alignmentTokenLayer.tokens || [];
  const tokenBegin = segment.begin;
  const tokenEnd = segment.end;
  const newAlignmentEnd = tokenBegin + cpLength(next);
  const body = bodyOf(info);
  const newTextLength = cpLength(body) - (tokenEnd - tokenBegin) + cpLength(next);

  const inversion = startMoved(segment, timeBegin)
    ? findTemporalInversion(alignmentTokens, tokenBegin, timeBegin, segment.id)
    : null;
  if (inversion) {
    return {
      error: t(
        '{side, select, previous {The new time range would put this segment out of order with the previous segment.} other {The new time range would put this segment out of order with the next segment.}}',
        { side: inversion },
      ),
    };
  }

  // Overlap check in POST-edit coordinates: the edit shifts every later token
  // by (newLen - oldLen). Without projecting, growing the text past the next
  // token reads as a false overlap.
  const editDelta = cpLength(next) - (tokenEnd - tokenBegin);
  const projectedTokens = alignmentTokens.map((tok) =>
    tok.id !== segment.id && tok.begin >= tokenEnd
      ? { ...tok, begin: tok.begin + editDelta, end: tok.end + editDelta }
      : tok,
  );
  if (findOverlappingAlignment(projectedTokens, tokenBegin, newAlignmentEnd, segment.id)) {
    return { error: t('The edited segment would overlap an existing segment.') };
  }

  const sentences = info.sentenceTokenLayer.tokens || [];
  return {
    gaps: gaps.map((g) => {
      const side =
        g.start !== g.end
          ? null
          : g.start === 0
            ? 'after'
            : g.start === tokenEnd - tokenBegin
              ? 'before'
              : null;
      return {
        ...g,
        start: g.start + tokenBegin,
        end: g.end + tokenBegin,
        ...(side ? { side } : {}),
      };
    }),
    extent: { begin: tokenBegin, end: newAlignmentEnd },
    seedLength: sentences.length === 0 && newTextLength > 0 ? newTextLength : null,
  };
};

// The ops of gaps (plaid-client `gapsToOps`, one op per gap), each
// with the `side` its gap was typed on.
export const sidedOps = (gaps) =>
  gapsToOps(gaps).map((op, i) => (gaps[i]?.side ? { ...op, side: gaps[i].side } : op));

// The metadata patch of a row edit: each of the row's keys `mine` sets to
// another value than `was` has (the segment's), and the writer's stamp.
const rowPatch = (mine, was, stamp) => {
  const patch = {};
  for (const key of ROW_KEYS) {
    if (sameRowValue(key, rowValue(mine, key), rowValue(was, key))) continue;
    patch[key] = key === 'speaker' ? mine.speaker || null : rowValue(mine, key);
  }
  return { ...patch, ...(stamp || {}) };
};

// The text delete that takes `segment`'s text with it: the surrounding
// whitespace is swallowed, keeping ONE separator when text survives on both
// sides so the neighbours do not run together. It is a line break when there
// is one on either side, else the first whitespace there is, and none where
// there is none (a script written without spaces). Whitespace the segment
// itself holds at its ends counts: a segment may end in its line's break
// (`rowText`). `ops` in the order they are
// made, and `range`, the stretch of `body` they delete, or null. No op for a
// segment with no text.
//
// The separator is always kept at the end of the text before, where the
// sentence that text is in holds it. A line break from further on takes the
// place of the space there.
const planDeleteText = (body, segment) => {
  if (segment.begin >= segment.end) return { ops: [], range: null };
  const beforeText = cpSlice(body, 0, segment.begin);
  const afterText = cpSlice(body, segment.end);
  const spaceBefore = beforeText.slice(beforeText.trimEnd().length);
  const spaceAfter = afterText.slice(0, afterText.length - afterText.trimStart().length);
  const start = segment.begin - cpLength(spaceBefore);
  const end = segment.end + cpLength(spaceAfter);
  const both = start > 0 && end < cpLength(body);
  const own = endsOf(cpSlice(body, segment.begin, segment.end));
  const spaces = both ? spaceBefore + own.lead + own.trail + spaceAfter : '';
  const separator = spaces.includes('\n') ? '\n' : spaces.slice(0, 1);
  const kept = both && spaceBefore ? 1 : 0;
  const index = start + kept;
  const ops = [{ type: 'delete', index, value: end - index }];
  if (separator && !(kept && spaceBefore[0] === separator)) {
    ops.push({ type: 'insert', index: start, value: separator });
    if (kept) ops.push({ type: 'delete', index: start + 1, value: 1 });
  }
  return { ops, range: [index, end] };
};

// The ids of the segments `info` holds, settled.
const segmentIds = (info) =>
  new Set((info.alignmentTokenLayer?.tokens || []).map((tok) => settledId(tok.id)));

// The segment a write names, as the document `info` holds it now: by its id,
// settled, since the write may have been made while it was pending. Null when
// it is gone. A segment someone else made is never taken for it, whatever its
// speaker and times: a write goes only onto the segment it was made on.
const segmentNow = (info, id) =>
  (info.alignmentTokenLayer?.tokens || []).find((tok) => settledId(tok.id) === settledId(id)) ??
  null;

// The entity rule for a write over one segment's text, on the document as
// read after a refusal: the segment is still there and still holds `over`,
// the text the write was made over, and the write goes again on `segment`.
// The segment holding `mine` already is the write landed (someone typed the
// same): `{ landed: true }`. Otherwise the conflict to refuse with, `{ stored,
// mine }`, `stored` null when the segment is gone. `segment` is the segment
// found, if any.
const segmentConflict = (info, id, over, mine) => {
  const segment = segmentNow(info, id);
  if (!segment) return { conflict: { stored: null, mine }, segment };
  const stored = cpSlice(bodyOf(info), segment.begin, segment.end);
  if (stored === over) return { segment };
  if (mine && stored === mine) return { landed: true, segment };
  return { conflict: { stored, mine }, segment };
};

// What a transcript row writes of a segment's metadata beside its text.
const ROW_KEYS = ['timeBegin', 'timeEnd', 'speaker'];

// A row key of segment metadata `m` as the row reads and sends it: a
// missing start is 0, a missing end is the start, and a blank speaker is none.
const rowValue = (m, key) => {
  const begin = m?.timeBegin ?? 0;
  if (key === 'timeBegin') return begin;
  if (key === 'timeEnd') return m?.timeEnd ?? begin;
  return m?.[key] || null;
};

// Two values of a row key the same: times within a millisecond.
const sameRowValue = (key, a, b) => (key === 'speaker' ? a === b : Math.abs(a - b) < 0.001);

// The metadata a segment made again after a refusal goes with: `mine`, the
// metadata the write was planned with, except for each of the row's keys it
// did not change from `was` (the segment's when the write was made), which
// takes the value stored now, `now`. So a speaker or a time someone else set
// meanwhile stays, and one this write set is written. Null when both changed
// the same key to different values: the write is refused as a conflict. The
// values are compared as the row reads them (`rowValue`).
const replannedMetadata = (mine, was = {}, now = {}) => {
  const out = { ...mine };
  for (const key of ROW_KEYS) {
    const [ours, before, stored] = [mine, was, now].map((m) => rowValue(m, key));
    if (!sameRowValue(key, ours, before)) {
      if (!sameRowValue(key, stored, before) && !sameRowValue(key, stored, ours)) return null;
      continue;
    }
    if (now?.[key] == null || now[key] === '') delete out[key];
    else out[key] = now[key];
  }
  return out;
};

/**
 * Run `fn`, the requests of one plan of a write, as an operation under the
 * key seed `keys` (plaid-client `keySeed`), numbered from 0 inside the write's
 * own operation. A send run again after its answer was lost sends each plan
 * it made again under that plan's keys, and a request that landed is answered
 * from what it stored. Without keys (a client that has none), `fn` alone.
 */
export const underKeys = (client, keys, fn) =>
  keys ? client.withOperation(null, fn, { keys }) : fn();

// A segment write refused without being sent (again): the body changed under
// it where it writes. A 409, as the server's own refusal is, so every screen
// takes it as changed elsewhere.
const textConflict = (conflict) =>
  Object.assign(new Error('HTTP 409 The text was changed since it was read.'), {
    status: 409,
    conflict,
  });

// The recording a write's times were chosen on: the document's media URL as
// the page showed it, whose `?v=` names the recording.
const recordingOf = (raw) => raw?.mediaUrl ?? null;

// Whether a row edit's metadata patch sets a time.
const setsTimes = (patch) => 'timeBegin' in patch || 'timeEnd' in patch;

const isSpace = (c) => /\s/u.test(c ?? '');

/**
 * Where `segment`'s text may be cut in two, as code points of `body`: where a
 * word begins after whitespace, or right after another word (a script written
 * without spaces), never inside one of `words` (the word tokens), and with
 * text left on both sides. Each cut is `{ at, leftEnd }`: the right half
 * begins at `at`, and the left half ends at `leftEnd`, before the whitespace
 * between them, as a new segment's text has none at its ends.
 */
export const segmentCuts = (body, segment, words = []) => {
  const cps = Array.from(cpSlice(body, segment.begin, segment.end));
  const at = new Set();
  for (let i = 1; i < cps.length; i++) {
    if (!isSpace(cps[i]) && isSpace(cps[i - 1])) at.add(segment.begin + i);
  }
  for (const w of words) {
    if (w.begin > segment.begin && w.begin < segment.end) at.add(w.begin);
  }
  const cuts = [];
  for (const p of [...at].sort((a, b) => a - b)) {
    if (words.some((w) => w.begin < p && p < w.end)) continue;
    let leftEnd = p;
    while (leftEnd > segment.begin && isSpace(cps[leftEnd - 1 - segment.begin])) leftEnd -= 1;
    if (leftEnd > segment.begin) cuts.push({ at: p, leftEnd });
  }
  return cuts;
};

// The metadata keys a merge settles itself: the times and the speaker are
// planned, provenance follows tokenReshape.js.
const MERGE_SETTLED = new Set(['timeBegin', 'timeEnd', 'speaker', ...PROVENANCE_KEYS]);

// What a write refused because the recording changed says, by what it left
// unsaved (`what`, as `_recordingRefusal` names it): the recording replaced,
// then deleted.
const NOT_SAVED = {
  Segment: [
    msg('Replaced elsewhere. Segment not saved.'),
    msg('Deleted elsewhere. Segment not saved.'),
  ],
  'Segment edit': [
    msg('Replaced elsewhere. Segment edit not saved.'),
    msg('Deleted elsewhere. Segment edit not saved.'),
  ],
  'Segment times': [
    msg('Replaced elsewhere. Segment times not saved.'),
    msg('Deleted elsewhere. Segment times not saved.'),
  ],
  'Word times': [
    msg('Replaced elsewhere. Word times not saved.'),
    msg('Deleted elsewhere. Word times not saved.'),
  ],
  'Segment split': [
    msg('Replaced elsewhere. Segment split not saved.'),
    msg('Deleted elsewhere. Segment split not saved.'),
  ],
  'Segment merge': [
    msg('Replaced elsewhere. Segment merge not saved.'),
    msg('Deleted elsewhere. Segment merge not saved.'),
  ],
};

/**
 * What a write refused because the recording changed says, for `what` it
 * left unsaved (a name `takeRecordingRefusal` answers, "Segment"), as the
 * recording was `replaced` or deleted.
 */
export const recordingRefusalText = (what, replaced) => {
  const [onReplace, onDelete] = NOT_SAVED[what];
  return t(replaced ? onReplace : onDelete);
};

export const alignmentMutations = {
  // What a segment write works on: the document's layers, the segments' layer
  // and the text's id (null without `needText` when there is no text yet), or
  // null, refused, when one is missing.
  _segmentTarget({ needText = true, needSentences = true } = {}) {
    const info = this.layerInfo;
    const { primaryTextLayer, alignmentTokenLayer, sentenceTokenLayer } = info;
    if (!primaryTextLayer || !alignmentTokenLayer || (needSentences && !sentenceTokenLayer)) {
      this.refuse(notSetUp('Required layers not found'));
      return null;
    }
    const textId = primaryTextLayer.text?.id ?? null;
    if (needText && !textId) {
      this.refuse(notSetUp('Text layer not found'));
      return null;
    }
    return { info, textId, alignmentTokenLayer };
  },

  // Create a new alignment by inserting `text` into the body at a position
  // chosen to preserve temporal ordering, then creating the alignment token
  // over the inserted range with `{timeBegin, timeEnd}` metadata. The text is
  // a sentence of its own: the sentence it lands in is cut around it
  // (`planCreate`), in the same batch.
  async createAlignment({ text, speaker, ...asked }) {
    const { timeBegin, timeEnd } = timesToStore(this.alignmentTokens, null, asked);
    // composed, as the server stores it, so the segment is measured on it
    const trimmed = composeText((text || '').trim()).text;
    if (!trimmed) {
      this.refuse(t('Segment text is required'));
      return false;
    }
    if (timeEnd < timeBegin) {
      this.refuse(t('Invalid time range: end must be at or after start'));
      return false;
    }
    const target = this._segmentTarget({ needText: false });
    if (!target) return false;
    const { info, textId: storedTextId } = target;
    // A document with no text yet gets one with its first segment
    // (`_ensureText`), under an id minted here.
    const newText = storedTextId ? null : pendingId();
    const textId = storedTextId ?? newText;
    const overlap = crossTalkProblem(info, { timeBegin, timeEnd, speaker }, null, {
      labelling: true,
    });
    if (overlap) {
      this.refuse(overlap);
      return false;
    }

    // The sentences the text's cuts make, under the same ids when the write
    // is made again after a refusal: an edit queued behind may name one.
    const sentenceIds = [pendingId(), pendingId(), pendingId()];
    const plan = planCreate(info, trimmed, timeBegin, sentenceIds);
    if (plan.error) {
      this.refuse(plan.error);
      return false;
    }
    const { own, others } = this._placeholdersFor(info, timeBegin, timeEnd, speaker);
    const meta = {
      ...alignmentMeta(timeBegin, timeEnd, own ?? speaker),
      ...(this.createStamp || {}),
    };
    const seen = recordingOf(this._raw);

    // A refused insert is made again where the segment goes in the body as
    // stored, when it still fits there. It only adds text, so it overwrites
    // nothing. The cross-talk rule is asked again of the document as stored,
    // where a segment made meanwhile may be one it overlaps. Its times were
    // chosen on the recording the page played: a recording replaced or
    // deleted meanwhile refuses it.
    const replan = (fresh, updated) => {
      const refusal = this._recordingRefusal(seen, updated, 'Segment');
      if (refusal) return { refusal };
      if (crossTalkProblem(fresh, { timeBegin, timeEnd, speaker }, null, { labelling: true })) {
        return { conflict: null };
      }
      // The placeholders given on the page, or none: given otherwise on the
      // document as stored, the write is refused and the row asks again.
      const labels = this._placeholdersFor(fresh, timeBegin, timeEnd, speaker);
      if (labels.own !== own || !sameLabels(labels.others, others)) return { conflict: null };
      const again = planCreate(fresh, trimmed, timeBegin, sentenceIds);
      return again.error ? { conflict: null } : { plan: again };
    };
    return this._showSegmentWrite(msg('Failed to create segment'), {
      textId,
      newText,
      ...plan,
      metadata: meta,
      speaker,
      placeholders: others,
      replan,
      recheck: this._sameRecording(seen, 'Segment'),
    });
  },

  // Change a segment's text, from its transcript row: `text` the row's new
  // text, and `edits` the changes typed in it (`rowGaps`). They are saved as
  // edits at the caret with the digest of the body they were made on
  // (`_showRowEdit`), and the segment is set over the new text, so it keeps
  // its id, and the words inside keep what the text rules keep of them. The
  // times and the speaker are written only where they differ from the
  // segment's. The text is the segment's value, and here it changed, so the
  // write carries the writer's value edit stamp: a verifier's rewrite makes
  // a transcriber's segment theirs, every provenance key gone, and a
  // contributor's marks it contributed. Times or a speaker alone confirm
  // (updateAlignmentBounds, updateAlignmentSpeaker).
  //
  // `asked`, the loss the row asked about and was answered Save anyway for
  // (or the loss it found and asked nothing about): the write goes only while
  // it deletes no more than that (REV-G1-1).
  async editAlignment(
    existingAlignmentId,
    { text, timeBegin, timeEnd, speaker, edits = null, asked = null },
  ) {
    // composed, as the server stores it, so the segment is measured on it
    const trimmed = composeText((text || '').trim()).text;
    if (!trimmed) {
      this.refuse(t('Segment text is required'));
      return false;
    }
    if (timeEnd < timeBegin) {
      this.refuse(t('Invalid time range: end must be at or after start'));
      return false;
    }
    const target = this._segmentTarget();
    if (!target) return false;
    const { info, textId, alignmentTokenLayer } = target;
    const alignmentTokens = alignmentTokenLayer.tokens || [];
    const existingAlignment = alignmentTokens.find((tok) => tok.id === existingAlignmentId);
    if (!existingAlignment) {
      this.refuse(t('Segment not found'));
      return false;
    }

    // What the edit changes, for the entity rule when it is refused.
    const over = cpSlice(this.body, existingAlignment.begin, existingAlignment.end);
    const next = rowText(over, trimmed);
    const gaps = rowGaps(over, next, edits);
    const mine = alignmentMeta(timeBegin, timeEnd, speaker);
    const was = existingAlignment.metadata;
    const overlap = crossTalkProblem(info, { timeBegin, timeEnd, speaker }, existingAlignment);
    if (overlap) {
      this.refuse(overlap);
      return false;
    }
    if (!gaps.length) {
      // Only spaces were typed: what else the row changed, or nothing.
      const s = (speaker || '').trim();
      return s === (was?.speaker || '')
        ? true
        : this.updateAlignmentSpeaker(existingAlignmentId, s);
    }
    const plan = planEdit(info, existingAlignment, gaps, next, timeBegin);
    if (plan.error) {
      this.refuse(plan.error);
      return false;
    }

    // Made again over the segment as stored: a speaker or a time someone else
    // set meanwhile is a change to another field of it, and stays, since only
    // the keys this edit changed are written. The same field changed on both
    // sides is a conflict. So is an edit that deletes more there than on this
    // page, where the question before it was asked (someone annotated the
    // words it deletes meanwhile, H2-1-2): refused, the row asks again.
    const seen = recordingOf(this._raw);
    const pageLoss = this.segmentEditLoss(existingAlignmentId, { text, edits }).loss;
    const seenLoss = asked ?? pageLoss;
    const timed = setsTimes(rowPatch(mine, was));
    const replan = (fresh, updated) => {
      const refusal = timed ? this._recordingRefusal(seen, updated, 'Segment edit') : null;
      if (refusal) return { refusal };
      const found = segmentConflict(fresh, existingAlignmentId, over, next);
      if (!found.segment || found.conflict || found.landed) return found;
      if (!replannedMetadata(mine, was, found.segment.metadata)) {
        return { conflict: { stored: over, mine: next } };
      }
      const patch = rowPatch(mine, was, this.segmentTextStamp(found.segment.metadata));
      // The segment as this write would leave it, held to the cross-talk rule
      // on the document as stored: a speaker given elsewhere meanwhile may
      // make the overlap a same-voice one.
      const after = mergeMetadata(found.segment.metadata, patch);
      const overlap = crossTalkProblem(
        fresh,
        { timeBegin: after.timeBegin ?? 0, timeEnd: after.timeEnd ?? 0, speaker: after.speaker },
        found.segment,
      );
      const again = overlap ? null : planEdit(fresh, found.segment, gaps, next, timeBegin);
      const grew = !lossWithin(
        this.segmentEditLoss(found.segment.id, { text, edits }, fresh).loss,
        seenLoss,
      );
      return !again || again.error || grew
        ? { conflict: { stored: over, mine: next } }
        : { plan: { ...again, patch } };
    };

    return this._showRowEdit(msg('Failed to edit segment'), {
      textId,
      segmentId: existingAlignmentId,
      ...plan,
      typed: next,
      patch: rowPatch(mine, was, this.segmentTextStamp(was)),
      speaker,
      replan,
      recheck: timed ? this._sameRecording(seen, 'Segment edit') : null,
      // The page was read while the question was open, and holds more now:
      // counted again on a read before it goes.
      recount: !lossWithin(pageLoss, seenLoss),
    });
  },

  // Make a segment over text already in the baseline: no character changes,
  // one token is created over `[begin, end)` (code points into the body). The
  // range has to lie in the stretch a segment at this time may take (between
  // the segments that start before it and those that start after, see
  // `alignableRange`)
  // and may not overlap another segment.
  async alignBaseline({ begin, end, speaker, ...asked }) {
    const { timeBegin, timeEnd } = timesToStore(this.alignmentTokens, null, asked);
    if (timeEnd < timeBegin) {
      this.refuse(t('Invalid time range: end must be at or after start'));
      return false;
    }
    const target = this._segmentTarget();
    if (!target) return false;
    const { info, textId, alignmentTokenLayer } = target;

    const fullText = this.body;
    const bodyLength = cpLength(fullText);
    const inRange =
      Number.isInteger(begin) &&
      Number.isInteger(end) &&
      begin >= 0 &&
      begin < end &&
      end <= bodyLength;
    if (!inRange || !cpSlice(fullText, begin, end).trim()) {
      this.refuse(t('Select the text this segment covers.'));
      return false;
    }

    const alignmentTokens = alignmentTokenLayer.tokens || [];
    const { leftBoundary, rightBoundary } = alignableRange(alignmentTokens, bodyLength, timeBegin);
    if (begin < leftBoundary || end > rightBoundary) {
      this.refuse(
        t(
          'The selected text lies outside the reach of this time range: a neighboring segment would fall out of time order. Adjust the time range or the neighboring segments.',
        ),
      );
      return false;
    }
    if (findOverlappingAlignment(alignmentTokens, begin, end)) {
      this.refuse(t('The selected text overlaps an existing segment.'));
      return false;
    }
    const overlap = crossTalkProblem(info, { timeBegin, timeEnd, speaker }, null, {
      labelling: true,
    });
    if (overlap) {
      this.refuse(overlap);
      return false;
    }

    const { own, others } = this._placeholdersFor(info, timeBegin, timeEnd, speaker);
    const meta = {
      ...alignmentMeta(timeBegin, timeEnd, own ?? speaker),
      ...(this.createStamp || {}),
    };
    return this._showSegmentWrite(msg('Failed to create segment from existing text'), {
      textId,
      textOps: [],
      token: { begin, end },
      metadata: meta,
      cuts: [],
      seeded: null,
      speaker,
      placeholders: others,
      // A time left on a word that had no segment is trimmed to this one.
      wordTimes: segmentTimeChanges(info, [{ begin, end, metadata: meta }]),
      recheck: this._sameRecording(recordingOf(this._raw), 'Segment'),
    });
  },

  // What deleting a segment with its text takes, on every layer of the text:
  // every token within the stretch the delete removes (the whitespace it
  // swallows included, so a sentence it completes), whoever made it, with
  // what is on them (REV-N5-APPS R1). The segment itself is what is asked to
  // go and is not counted. `{annotations, links, shortened}`.
  // `info`, the layers it is counted on: the page's, or a document just read.
  segmentDeleteLoss(alignmentId, info = this.layerInfo) {
    const segment = (info.alignmentTokenLayer?.tokens || []).find((tok) => tok.id === alignmentId);
    if (!segment) return { annotations: 0, links: 0, shortened: { annotations: 0, links: 0 } };
    const body = bodyOf(info);
    const { range } = planDeleteText(body, segment);
    const ranges = range ? [range] : [];
    const loss = countTextDeleteLoss(info.primaryTextLayer?.tokenLayers || [], ranges, {
      except: [segment.id],
      vocabLinks: Object.values(this.vocabularies || {}).flatMap((v) => v?.vocabLinks || []),
      content: personsWorkOn(info),
    });
    return { annotations: loss.annotations, links: loss.links, shortened: loss.shortened };
  },

  // What a row edit takes away, for the question before it is saved: `text`
  // and `edits` as `editAlignment` takes them. `stretches`, the stretches of
  // the body it removes as the Baseline tab's save reads them (plaid-ui
  // removedStretches), `joined`, the words it joins (wordsJoinedBySave), and
  // `loss`, what is on the tokens wholly inside those stretches, as for a
  // segment deleted with its text (`segmentDeleteLoss`), and what the joined
  // words lose. The segment keeps its id and is not counted.
  segmentEditLoss(alignmentId, { text, edits = null }, info = this.layerInfo) {
    const none = { annotations: 0, links: 0, shortened: { annotations: 0, links: 0 } };
    const body = bodyOf(info);
    const segment = (info.alignmentTokenLayer?.tokens || []).find((tok) => tok.id === alignmentId);
    const trimmed = composeText((text || '').trim()).text;
    if (!segment || !trimmed) return { stretches: [], joined: [], loss: none };
    const over = cpSlice(body, segment.begin, segment.end);
    const gaps = rowGaps(over, rowText(over, trimmed), edits).map((g) => ({
      ...g,
      start: g.start + segment.begin,
      end: g.end + segment.begin,
    }));
    const words = (info.primaryTokenLayer?.tokens || []).map((tok) => [tok.begin, tok.end]);
    const stretches = removedStretches(body, gaps, words);
    if (!stretches.length) return { stretches, joined: [], loss: none };
    const joined = wordsJoinedBySave(info, body, gaps);
    const counted = countTextDeleteLoss(
      info.primaryTextLayer?.tokenLayers || [],
      stretches.map(([b, e]) => [b, e]),
      {
        except: [segment.id],
        joined: joined.flat().map((tok) => tok.id),
        vocabLinks: Object.values(this.vocabularies || {}).flatMap((v) => v?.vocabLinks || []),
        content: personsWorkOn(info),
      },
    );
    const loss = withJoinedWordLoss(counted, this.vocabularies, joined);
    return {
      stretches,
      joined,
      loss: { annotations: loss.annotations, links: loss.links, shortened: loss.shortened },
    };
  },

  // Delete a segment. By default only the segment goes and its text stays in
  // the baseline, words and annotations included. With `deleteText` its text
  // is deleted too and the cascade takes the token; the surrounding whitespace
  // is swallowed, keeping ONE separator when text survives on both sides so
  // the neighbours do not run together. Either way the document is patched
  // before the request goes out, so the row leaves at once; a failure reloads.
  // `asked`, the loss the trash asked about (or found and asked nothing
  // about), as for `editAlignment`.
  async deleteAlignment(alignmentId, { deleteText = false, asked = null } = {}) {
    const target = this._segmentTarget({ needSentences: false });
    if (!target) return false;
    const { textId, alignmentTokenLayer } = target;
    const existingAlignment = (alignmentTokenLayer.tokens || []).find(
      (tok) => tok.id === alignmentId,
    );
    if (!existingAlignment) {
      this.refuse(t('Segment not found'));
      return false;
    }

    const label = msg('Failed to delete segment');
    if (!this._canWrite(label)) return false;
    if (!deleteText) return this._dropSegments(label, [existingAlignment], textId);

    const { ops: textOps } = planDeleteText(this.body, existingAlignment);
    // What the delete takes, for the entity rule when it is refused.
    const over = cpSlice(this.body, existingAlignment.begin, existingAlignment.end);
    // What it deletes besides, as the person was asked about it.
    const pageLoss = this.segmentDeleteLoss(alignmentId);
    const seenLoss = asked ?? pageLoss;
    const planned = this._plannedText();

    // The segment is deleted in its own right, then its text. It used to go
    // through the text edit alone, on the strength of the server's cascade
    // (a token inside a deleted stretch goes with it), which holds for a
    // segment with text and fails for one with none: nothing to delete, no
    // cascade, and the segment the person had just confirmed deleting was
    // still there. The first real user found it on her empty segments. The
    // two go in one batch, so a text refused as changed deletes nothing.
    const show = (id, ops) => (next, infoNext, vocabs) => {
      removeTokensLocally(next, textId, [id], vocabs);
      if (ops.length) applyTextEditsLocally(next, textId, ops, vocabs);
    };
    this._applyRawPatch(show(alignmentId, textOps));
    const send = (id, ops, base) =>
      this._client.batched(async (b) => {
        b.tokens.delete(settledId(id));
        if (ops.length) b.texts.update(textId, ops, undefined, { base });
      });
    // What is sent, kept outside the send (see `_sendOverSegmentText`).
    const state = {
      planned,
      send: (base) => send(alignmentId, textOps, base),
      recount: !lossWithin(pageLoss, seenLoss),
    };
    return this._queueWrite(label, async () => {
      if (!textOps.length) {
        await this._client.tokens.delete(settledId(alignmentId));
        return;
      }
      const results = await this._sendOverSegmentText(state, {
        // Sent again only over the segment as it was: a text changed
        // meanwhile is refused, and the row comes back with it. So is a
        // delete that takes more there than this page counted (someone
        // annotated its words meanwhile, H2-1-2): the trash asks again.
        replan: (fresh, updated) => {
          const found = segmentConflict(fresh, alignmentId, over, '');
          if (found.conflict) return { conflict: found.conflict };
          const { segment } = found;
          if (!lossWithin(this.segmentDeleteLoss(segment.id, fresh), seenLoss)) {
            return { conflict: { stored: over, mine: '' } };
          }
          const { ops } = planDeleteText(bodyOf(fresh), segment);
          return {
            send: (base) => send(segment.id, ops, base),
            show: () => this._showRead(updated, show(segment.id, ops)),
          };
        },
        // A delete whose key was sent before with another request, or
        // refused after the client sent it again: it landed when the segment
        // is gone.
        landed: (fresh) => !segmentIds(fresh).has(settledId(alignmentId)),
        readOnRefusal: true,
      });
      this._heardText(textId, results?.[1]?.body);
      // A replayed answer (this send run again, or the client's own resend)
      // carries the body as it was: what is stored is read once the queue has
      // drained.
      if (state.again || wasReplayed(results)) this._reloadOnceDrained();
    });
  },

  // Delete several segments at once, times and speakers only: their text stays
  // in the baseline. One operation, mirrored locally rather than reloaded.
  async deleteAlignments(ids) {
    const info = this.layerInfo;
    const textId = info.primaryTextLayer?.text?.id;
    const asked = new Set(ids);
    const wanted = (info.alignmentTokenLayer?.tokens || []).filter((tok) => asked.has(tok.id));
    if (!textId || !wanted.length) return false;
    const label = msg('Failed to delete segments');
    if (!this._canWrite(label)) return false;
    return this._dropSegments(label, wanted, textId);
  },

  // `segments` deleted with their text kept, shown and sent: their words have
  // no time any more (wordTimes.js), in the same batch.
  _dropSegments(label, segments, textId) {
    const ids = segments.map((tok) => tok.id);
    const wordTimes = deletedSegmentTimes(this.layerInfo, segments);
    this._applyRawPatch((next, infoNext, vocabs) => {
      showWordTimes(infoNext, wordTimes);
      removeTokensLocally(next, textId, ids, vocabs);
    });
    const drop = (c) =>
      ids.length === 1
        ? c.tokens.delete(settledId(ids[0]))
        : c.tokens.bulkDelete(ids.map(settledId));
    return this._queueWrite(label, () =>
      wordTimes.size
        ? this._client.batched(async (b) => {
            drop(b);
            sendWordTimes(b, wordTimes);
          })
        : drop(this._client),
    );
  },

  // The placeholder speakers a new segment with these times and this speaker
  // gives (placeholderSpeakers.js) on the layers `info`: `own`, its own, or
  // null, and `others`, the segments it overlaps.
  _placeholdersFor(info, timeBegin, timeEnd, speaker) {
    const labels = placeholdersAfter(info.alignmentTokenLayer?.tokens || [], [
      { id: NEW_SEGMENT, metadata: alignmentMeta(timeBegin, timeEnd, speaker) },
    ]);
    return { own: labels.get(NEW_SEGMENT) ?? null, others: without(labels, NEW_SEGMENT) };
  },

  /**
   * Why segment `alignmentId` may not take these times (seconds), or null: an
   * end before the start, the time-order rule, or the overlap rule
   * (alignmentTimes.js). What `updateAlignmentBounds` refuses with.
   */
  segmentTimesProblem(alignmentId, asked) {
    const tokens = this.layerInfo.alignmentTokenLayer?.tokens || [];
    const { timeBegin, timeEnd } = timesToStore(tokens, alignmentId, asked);
    const token = tokens.find((tok) => tok.id === alignmentId);
    if (!token) return t('Segment not found');
    if (timeEnd < timeBegin) return t('Invalid time range: end must be at or after start');
    // Bounds are metadata-only with no _reload, so a temporal/positional
    // inversion here would persist silently. Guard it like createAlignment does.
    const inversion = startMoved(token, timeBegin)
      ? findTemporalInversion(tokens, token.begin, timeBegin, alignmentId)
      : null;
    if (inversion) {
      return t(
        '{side, select, previous {The new time range would put this segment out of order with the previous segment.} other {The new time range would put this segment out of order with the next segment.}}',
        { side: inversion },
      );
    }
    // In time the only rule is the overlap rule (alignmentTimes.js), with
    // the placeholder speakers the write would give (placeholderSpeakers.js).
    return rangeProblem(allAsLabelled(tokens), alignmentId, timeBegin, timeEnd, {
      minWidth: 0,
      format: formatTime,
    });
  },

  // Resize: just metadata. No text edit, no cascade. Patches the alignment's
  // metadata in place, and trims the times of its words to the new ones
  // (wordTimes.js) in the same batch.
  async updateAlignmentBounds(alignmentId, asked) {
    const info = this.layerInfo;
    const alignmentTokenLayer = info.alignmentTokenLayer;
    const token = (alignmentTokenLayer?.tokens || []).find((tok) => tok.id === alignmentId);
    if (!token) {
      this.refuse(t('Segment not found'));
      return false;
    }
    const { timeBegin, timeEnd } = timesToStore(alignmentTokenLayer.tokens, alignmentId, asked);
    // The times it has: no write, so no edit stamp confirms a machine segment.
    const same = (a, b) => Math.abs(a - (b || 0)) < 0.0005;
    if (same(timeBegin, token.metadata?.timeBegin) && same(timeEnd, token.metadata?.timeEnd)) {
      return true;
    }
    const problem = this.segmentTimesProblem(alignmentId, { timeBegin, timeEnd });
    if (problem) {
      this.refuse(problem);
      return false;
    }

    const label = msg('Failed to update segment times');
    if (!this._canWrite(label)) return false;
    // PATCH (shallow-merge), not setMetadata (full replace): a manual boundary
    // drag must preserve the segment's provenance (prov/provSource/provDetail),
    // and per the cross-app convention a person's edit carries the writer's
    // stamp (write-contract rule 3: a verifier's confirms a machine-made or
    // contributed segment, a contributor's marks it contributed). setMetadata
    // would wipe prov, recording a machine-made segment as origin-less.
    const labels = placeholdersAfter(alignmentTokenLayer.tokens, [
      { ...token, metadata: { ...token.metadata, timeBegin, timeEnd } },
    ]);
    const others = without(labels, alignmentId);
    const patch = {
      timeBegin,
      timeEnd,
      ...(labels.has(alignmentId) ? { speaker: labels.get(alignmentId) } : {}),
      ...(this.editStamp(token.metadata) || {}),
    };
    const wordTimes = segmentTimeChanges(info, [
      { ...token, metadata: mergeMetadata(token.metadata, patch) },
    ]);
    const recheck = this._sameRecording(recordingOf(this._raw), 'Segment times');
    this._applyRawPatch((next, infoNext) => {
      const tok = (infoNext.alignmentTokenLayer?.tokens || []).find((x) => x.id === alignmentId);
      if (tok) tok.metadata = mergeMetadata(tok.metadata, patch);
      showPlaceholders(infoNext, others);
      showWordTimes(infoNext, wordTimes);
    });
    return this._queueWrite(
      label,
      () =>
        others.size || wordTimes.size
          ? this._client.batched(async (b) => {
              b.tokens.patchMetadata(settledId(alignmentId), metadataOps(patch));
              sendPlaceholders(b, others);
              sendWordTimes(b, wordTimes);
            })
          : this._client.tokens.patchMetadata(settledId(alignmentId), metadataOps(patch)),
      undefined,
      { recheck },
    );
  },

  // Speaker-only edit (diarization): patch just the `speaker` label on an
  // alignment token. No text edit, no cascade, no token churn — so relabeling a
  // segment's speaker never rewrites the baseline or the sentence partition and
  // never changes the token id. A blank value clears the label (a delete op).
  async updateAlignmentSpeaker(alignmentId, speaker) {
    const info = this.layerInfo;
    const token = (info.alignmentTokenLayer?.tokens || []).find((tok) => tok.id === alignmentId);
    if (!token) {
      this.refuse(t('Segment not found'));
      return false;
    }
    const value = (speaker || '').trim();
    // The speaker is half of the cross-talk rule, so a rename or a clear is
    // held to it as a time edit is.
    const { timeBegin = 0 } = token.metadata || {};
    const timeEnd = token.metadata?.timeEnd ?? timeBegin;
    const overlap = crossTalkProblem(info, { timeBegin, timeEnd, speaker: value }, token);
    if (overlap) {
      this.refuse(overlap);
      return false;
    }
    const label = msg('Failed to update speaker');
    if (!this._canWrite(label)) return false;
    // A person's edit carries the writer's stamp (write-contract rule 3), and
    // choosing a segment's speaker is one. A blank clears it (a delete op).
    const patch = { speaker: value || null, ...(this.editStamp(token.metadata) || {}) };
    this._applyRawPatch((next, infoNext) => {
      const tok = (infoNext.alignmentTokenLayer?.tokens || []).find((x) => x.id === alignmentId);
      if (tok) tok.metadata = mergeMetadata(tok.metadata, patch);
    });
    return this._queueWrite(label, async () => {
      await this._client.tokens.patchMetadata(settledId(alignmentId), metadataOps(patch));
      await this._rememberSpeaker(value);
    });
  },

  // Accept a marked segment's text as it is (Enter or the check in its
  // Media row): the segment keeps its text, times and speaker and merges
  // the writer's confirm stamp, as confirmSentenceSpan does a sentence's
  // value. No-op (true) when there is nothing for this writer to confirm.
  async confirmAlignment(alignmentId) {
    const segmentIn = (info) =>
      (info.alignmentTokenLayer?.tokens || []).find((tok) => tok.id === alignmentId);
    const confirm = this.confirmStamp(segmentIn(this.layerInfo)?.metadata);
    if (!confirm) return true;
    const label = msg('Failed to accept segment');
    if (!this._canWrite(label)) return false;
    this._applyRawPatch((next, infoNext) => {
      const tok = segmentIn(infoNext);
      if (tok) tok.metadata = mergeMetadata(tok.metadata, confirm);
    });
    return this._queueWrite(
      label,
      () => this._client.tokens.patchMetadata(settledId(alignmentId), metadataOps(confirm)),
      undefined,
      { kind: 'review' },
    );
  },

  // SPLIT AND MERGE. A segment is a token on the alignment layer, beside the
  // sentences and the words, so cutting or joining segments changes no
  // character of the baseline and no word, morpheme or value on them: each
  // word keeps its place in the text and goes with the half its text is in.
  // The sentences follow only in the plain case: a segment that is exactly
  // one sentence (`sentenceOfSegment`) splits its sentence at the same place,
  // and two segments that are each exactly one sentence merge their
  // sentences, each as the Tokenize tab splits and merges sentences. Any
  // other sentences stay as they are.
  // What the segment itself carries goes as a split or merge of any token in
  // the app goes (tokenReshape.js, sentences.js): the left half keeps the
  // segment and what is on it, the right half is new with the provenance, and
  // a merge keeps the earlier segment, with the later one's annotations moved
  // onto it by the server. Only a relation another layer keeps inside one
  // segment can be lost, by a split, and the speaker or a value of the later
  // segment by a merge: the plan says so, for the screen to ask.

  /**
   * How splitting segment `alignmentId` at `time` (seconds) would go, or
   * `{ error }`. `at` is where in its text (a code point of the body) the cut
   * is wanted, as a caret puts it: the cut between words nearest it is taken.
   * Without one, the cut nearest the time's share of the segment. Answers
   * `{ segment, time, at, leftEnd, loss, sentence }`, `loss` as countSplitLoss
   * counts, and `sentence` the segment's own sentence, split with it, or null.
   * A segment whose text has no cut between words is split in time only:
   * `{ segment, time, times, proposal, loss }`, the segment's new `times` and
   * the other half's, which no segment takes.
   */
  segmentSplitPlan(alignmentId, { time, at = null } = {}) {
    const info = this.layerInfo;
    const segment = (info.alignmentTokenLayer?.tokens || []).find((tok) => tok.id === alignmentId);
    if (!segment) return { error: t('Segment not found') };
    const timeBegin = segment.metadata?.timeBegin ?? 0;
    const timeEnd = segment.metadata?.timeEnd ?? timeBegin;
    if (!Number.isFinite(time) || time < timeBegin || time > timeEnd) {
      return { error: t('Playback must be inside the segment.') };
    }
    if (time < timeBegin + MIN_SEGMENT || time > timeEnd - MIN_SEGMENT) {
      return { error: t('Playback is too close to the edge of the segment.') };
    }
    // Words only: a token the ignored-tokens rule excludes is text, so a split
    // offers the same cuts with and without ud's punctuation tokens.
    const ignored = readIgnoredTokens(info.primaryTokenLayer?.config);
    const words = (info.primaryTokenLayer?.tokens || []).filter(
      (w) =>
        w.end > segment.begin &&
        w.begin < segment.end &&
        !isTokenIgnored(cpSlice(this.body, w.begin, w.end), ignored),
    );
    const cuts = segmentCuts(this.body, segment, words);
    // The caret at the very start or end of the text cuts it there, which
    // leaves one half no words.
    const atEdge = Number.isFinite(at) && (at <= segment.begin || at >= segment.end);
    if (!cuts.length || atEdge) {
      // Nowhere to cut the text (one word, text with no gap, or the caret at
      // an end): the split is in time only. The segment keeps all its text
      // and one half of its time, the first half unless the caret is at the
      // start of its text, and the other half is the screen's to propose
      // (`proposal`).
      const right = Number.isFinite(at) && at <= segment.begin;
      const times = right ? { timeBegin: time, timeEnd } : { timeBegin, timeEnd: time };
      const problem = this.segmentTimesProblem(segment.id, times);
      if (problem) return { error: problem };
      return {
        segment,
        time,
        at: null,
        times,
        proposal: right ? { timeBegin, timeEnd: time } : { timeBegin: time, timeEnd },
        loss: { annotations: 0, links: 0 },
      };
    }
    const wanted = Number.isFinite(at)
      ? at
      : segment.begin +
        ((segment.end - segment.begin) * (time - timeBegin)) / (timeEnd - timeBegin);
    // How far `wanted` is from a cut's gap, from the end of the word before
    // it to the start of the next: none inside it (H10-1, a caret right after
    // a one-letter word is in the gap after it).
    const off = (c) => Math.max(0, c.leftEnd - wanted, wanted - c.at);
    const cut = cuts.reduce((best, c) => (off(c) < off(best) ? c : best));
    // The second half starts at `time` and keeps the time-order rule like any
    // other new segment: cross-talk that starts earlier with its text after
    // this one would leave both segments' times unchangeable.
    const inversion = findTemporalInversion(
      info.alignmentTokenLayer?.tokens || [],
      cut.at,
      time,
      segment.id,
    );
    if (inversion === 'previous')
      return { error: t('Playback is past the start of the next segment.') };
    if (inversion)
      return { error: t('The second half would be out of order with another segment.') };
    const layers = info.primaryTextLayer?.tokenLayers || [];
    // A segment that is exactly one sentence splits its sentence at the same
    // place, which can cut relations kept inside the sentence too.
    const sentence = sentenceOfSegment(info.sentenceTokenLayer?.tokens, this.body, segment);
    const loss = countSplitLoss(layers, segment.id, cut.at);
    if (sentence) {
      const more = countSplitLoss(layers, sentence.id, cut.at);
      const relationIds = [...new Set([...loss.relationIds, ...more.relationIds])];
      Object.assign(loss, {
        relationIds,
        relations: relationIds.length,
        annotations: relationIds.length,
      });
    }
    return { segment, time, at: cut.at, leftEnd: cut.leftEnd, loss, sentence };
  },

  // Split a segment in two at `time`, its text between words (see
  // `segmentSplitPlan`). The left half keeps the segment, ending at `time`,
  // and the right half is new, from `time`, with the same speaker. Shown at
  // once, the right half under a pending id, and sent as one batch.
  async splitSegment(alignmentId, { time, at = null } = {}) {
    const plan = this.segmentSplitPlan(alignmentId, { time, at });
    if (plan.error) {
      this.refuse(plan.error);
      return false;
    }
    // In time only: the segment's times, and its text stays whole.
    if (plan.times) return this.updateAlignmentBounds(alignmentId, plan.times);
    const textId = this.layerInfo.primaryTextLayer?.text?.id;
    if (!textId) {
      this.refuse(notSetUp('Text layer not found'));
      return false;
    }
    const label = msg('Failed to split segment');
    if (!this._canWrite(label)) return false;
    const { segment, leftEnd } = plan;
    const cutAt = plan.at;
    const was = segment.metadata || {};
    const timeEnd = was.timeEnd ?? was.timeBegin ?? 0;
    const stamp = (m) => this.editStamp(m);
    const leftPatch = { timeEnd: time, ...(survivorPatch(was, {}, stamp) || {}) };
    const rightMetadata = {
      ...alignmentMeta(time, timeEnd, was.speaker),
      ...(newHalfMetadata(was, stamp) || {}),
    };
    const rightId = pendingId();
    // The words of each half keep what of their times is in it.
    const wordTimes = segmentTimeChanges(this.layerInfo, [
      { ...segment, end: leftEnd, metadata: mergeMetadata(was, leftPatch) },
      { id: rightId, begin: cutAt, end: segment.end, metadata: rightMetadata },
    ]);
    this._applyRawPatch((next, infoNext) => {
      showWordTimes(infoNext, wordTimes);
      // The relations the split cuts go in its own transaction, so they
      // leave this copy with it, as a sentence split's do.
      const layers = infoNext.primaryTextLayer?.tokenLayers || [];
      dropRelations(layers, countSplitLoss(layers, segment.id, cutAt).relationIds);
      const left = (infoNext.alignmentTokenLayer?.tokens || []).find(
        (tok) => tok.id === segment.id,
      );
      if (left) {
        left.end = leftEnd;
        left.metadata = mergeMetadata(left.metadata || {}, leftPatch);
      }
      pushAlignmentToken(infoNext, {
        id: rightId,
        text: textId,
        begin: cutAt,
        end: segment.end,
        metadata: { ...rightMetadata },
      });
    });
    // The segment's own sentence is split at the same place, as the Tokenize
    // tab splits a sentence.
    const sentenceSplit = plan.sentence ? this._showSentenceSplit(plan.sentence, cutAt) : null;
    const recheck = this._sameRecording(recordingOf(this._raw), 'Segment split');
    return this._queueWrite(
      label,
      async () => {
        const id = settledId(segment.id);
        await this._client.batched(async (b) => {
          b.tokens.split(id, cutAt, undefined, { id: rightId });
          if (leftEnd < cutAt) b.tokens.update(id, undefined, leftEnd);
          b.tokens.patchMetadata(id, metadataOps(leftPatch));
          b.tokens.patchMetadata(rightId, newHalfOps(was, rightMetadata));
          if (sentenceSplit) sendSentenceSplits(b, [sentenceSplit]);
          sendWordTimes(b, wordTimes);
        });
        this._settle(
          new Map([
            [rightId, rightId],
            ...(sentenceSplit ? [[sentenceSplit.rightId, sentenceSplit.rightId]] : []),
          ]),
        );
      },
      undefined,
      { recheck },
    );
  },

  /**
   * How merging segment `alignmentId` with the next one in the text would go,
   * or `{ error }`. The next one is the segment after it in time, unless that
   * one is cross-talk or in another sentence, which are refused, except when
   * each is exactly one sentence (`sentences`, `{ kept, gone }`, merged with
   * them). Answers `{ segment, next, times,
   * speaker, sentences, loss }`: the merged times and speaker, and in `loss` the next
   * segment's speaker when the two differ (`speaker`) and the keys of its
   * metadata with another value than this one's (`keys`), which the merge
   * drops.
   *
   * `nextId`, the segment the screen shows after this one: refused when the
   * next one in the text is another, as in a document whose segments are out
   * of time order (a FLEx import's times).
   */
  segmentMergePlan(alignmentId, { nextId = null } = {}) {
    const info = this.layerInfo;
    const tokens = [...(info.alignmentTokenLayer?.tokens || [])].sort(sortByBegin);
    const i = tokens.findIndex((tok) => tok.id === alignmentId);
    if (i < 0) return { error: t('Segment not found') };
    const segment = tokens[i];
    const next = tokens[i + 1];
    if (nextId != null && settledId(next?.id) !== settledId(nextId)) {
      return { error: t('The two segments are not next to each other in the text.') };
    }
    if (!next) return { error: t('This is the last segment.') };
    // Two segments that are each exactly one sentence, one right after the
    // other, merge their sentences too. Otherwise a segment across a
    // sentence break would belong to no sentence in an ELAN export, and
    // merging sentences is the Tokenize tab's.
    const sentences = info.sentenceTokenLayer?.tokens || [];
    const sentenceBreak = sentences.some((s) => s.begin > segment.begin && s.begin < next.end);
    let joined = null;
    if (sentenceBreak) {
      const kept = sentenceOfSegment(sentences, this.body, segment);
      const gone = kept && sentenceOfSegment(sentences, this.body, next);
      if (!gone || kept.end !== gone.begin) {
        return { error: t('The two segments are in different sentences.') };
      }
      joined = { kept, gone };
    }
    const a = segment.metadata || {};
    const b = next.metadata || {};
    const aBegin = a.timeBegin ?? 0;
    const aEnd = a.timeEnd ?? aBegin;
    const bBegin = b.timeBegin ?? 0;
    const bEnd = b.timeEnd ?? bBegin;
    if (bBegin < aEnd && bEnd > aBegin) return { error: t('The next segment overlaps this one.') };
    const own = (a.speaker || '').trim();
    const theirs = (b.speaker || '').trim();
    const speaker = own || theirs;
    const times = { timeBegin: Math.min(aBegin, bBegin), timeEnd: Math.max(aEnd, bEnd) };
    const rest = tokens.filter((tok) => tok.id !== next.id);
    const merged = {
      ...segment,
      metadata: { ...a, ...alignmentMeta(times.timeBegin, times.timeEnd, speaker) },
    };
    const problem = overlapProblem(allAsLabelled(rest), asLabelled(merged), { format: formatTime });
    if (problem) return { error: problem };
    const keys = Object.keys(b).filter(
      (k) => !MERGE_SETTLED.has(k) && JSON.stringify(b[k]) !== JSON.stringify(a[k]),
    );
    return {
      segment,
      next,
      times,
      speaker,
      // The placeholder speakers the merge gives (placeholderSpeakers.js).
      placeholders: placeholdersAfter(rest, [merged]),
      sentences: joined,
      loss: { speaker: own && theirs && own !== theirs ? theirs : null, keys },
    };
  },

  // Merge a segment with the next one (see `segmentMergePlan`): the earlier
  // segment survives over both texts, and the text between them, with both
  // stretches of time, and the later one goes, its annotations moved onto the
  // survivor. Shown at once and sent as one batch.
  async mergeSegment(alignmentId, { nextId = null } = {}) {
    const plan = this.segmentMergePlan(alignmentId, { nextId });
    if (plan.error) {
      this.refuse(plan.error);
      return false;
    }
    const label = msg('Failed to merge segments');
    if (!this._canWrite(label)) return false;
    const { segment, next, times, placeholders } = plan;
    const speaker = placeholders.get(segment.id) ?? plan.speaker;
    const others = without(placeholders, segment.id);
    const was = segment.metadata || {};
    const inherited = survivingProvenance([was, next.metadata]);
    const patch = {
      ...(survivorPatch(was, inherited, (m) => this.editStamp(m)) || {}),
    };
    if (times.timeBegin !== was.timeBegin) patch.timeBegin = times.timeBegin;
    if (times.timeEnd !== was.timeEnd) patch.timeEnd = times.timeEnd;
    if (speaker && speaker !== (was.speaker || '').trim()) patch.speaker = speaker;
    const gone = new Set([next.id]);
    // Words keep their times, which the merged time holds. Where the later
    // text is said first, no order of them follows the text, and both
    // segments' words lose theirs.
    const wordTimes =
      (next.metadata?.timeBegin ?? 0) < (was.timeBegin ?? 0)
        ? deletedSegmentTimes(this.layerInfo, [segment, next])
        : new Map();
    this._applyRawPatch((n, infoNext, vocabs) => {
      showWordTimes(infoNext, wordTimes);
      const layer = infoNext.alignmentTokenLayer;
      if (!Array.isArray(layer?.tokens)) return;
      const survivor = layer.tokens.find((tok) => tok.id === segment.id);
      if (survivor) {
        survivor.end = Math.max(survivor.end, next.end);
        survivor.metadata = mergeMetadata(survivor.metadata || {}, patch);
      }
      layer.tokens = layer.tokens.filter((tok) => !gone.has(tok.id));
      showPlaceholders(infoNext, others);
      // The server moves the later segment's spans and links onto the
      // survivor (token.clj merge-tokens): mirrored here.
      reparentSpans(layer.spanLayers, gone, segment.id);
      reparentVocabLinks(vocabs, gone, segment.id);
    });
    // Their sentences merged as the Tokenize tab merges two sentences.
    const sentenceMerge = plan.sentences
      ? this._showSentenceMerge(plan.sentences.kept, plan.sentences.gone)
      : null;
    const recheck = this._sameRecording(recordingOf(this._raw), 'Segment merge');
    return this._queueWrite(
      label,
      () =>
        this._client.batched(async (b) => {
          b.tokens.merge(settledId(segment.id), settledId(next.id));
          if (Object.keys(patch).length) {
            b.tokens.patchMetadata(settledId(segment.id), metadataOps(patch));
          }
          sendPlaceholders(b, others);
          sentenceMerge?.(b);
          sendWordTimes(b, wordTimes);
        }),
      undefined,
      { recheck },
    );
  },

  // Delete every alignment token. No text edit; alignments live on their own
  // layer and don't partition the body.
  async clearAlignments() {
    const info = this.layerInfo;
    const textId = info.primaryTextLayer?.text?.id;
    const alignmentTokens = info.alignmentTokenLayer?.tokens || [];
    if (alignmentTokens.length === 0) return false;
    const label = msg('Failed to delete segments');
    if (!this._canWrite(label)) return false;
    return this._dropSegments(label, alignmentTokens, textId);
  },

  // A segment written with a text edit or over text already there, shown at
  // once: the edit mirrored locally (textEdits.js), the segment under a
  // pending id, and the sentences that make its new text a sentence of its
  // own (`planCreate`): `cuts` of the sentences there, or, when the edit
  // leaves the partition empty, the partition made whole (`seeded`), each
  // new sentence under a pending id. The segment and the sentences are made
  // in ONE batch with the text edit, and the words the server makes for the
  // text it adds ("Tokenize new text") are shown from its answer. `replan(fresh)`
  // makes the write again on the layers of the document as stored, after a
  // refusal: `{ plan }` to send (with its own `metadata` when it differs),
  // or `{ conflict }` to refuse with. `recheck` is the write's
  // (`_sameRecording`), for when it waits behind a refused one.
  _showSegmentWrite(
    label,
    {
      textId,
      newText = null,
      textOps,
      token,
      metadata,
      cuts,
      seeded,
      speaker,
      placeholders = new Map(),
      wordTimes = new Map(),
      replan,
      recheck = null,
    },
  ) {
    if (!this._canWrite(label)) return false;
    const info = this.layerInfo;
    const alignmentLayerId = info.alignmentTokenLayer.id;
    const sentenceLayerId = info.sentenceTokenLayer.id;
    const planned = this._plannedText();
    // A write made again after a refusal keeps the ids it showed: the rows
    // were never made, and an edit queued behind it names them.
    const made = (plan, before = null) => ({
      textOps: plan.textOps,
      segment: {
        id: before?.segment.id ?? pendingId(),
        text: textId,
        ...plan.token,
        metadata: plan.metadata ?? metadata,
      },
      // The new text's sentence is made by the person writing, and a
      // sentence a person makes carries no mark (the writer's policy,
      // `reshapeStamp`), from a verifier or a contributor alike. So it
      // holds none of the stamp of the sentence it was cut from, which
      // keeps its own: typed text never reads as machine-made.
      cuts: (plan.cuts ?? []).map((cut) => ({ ...cut, metadata: null })),
      seeded: plan.seeded?.map((s) => ({ ...s, text: textId })) ?? null,
    });
    const show = (m) => (next, infoNext, vocabs) => {
      // The text a document with none gets with this write, shown empty
      // for the write's edits to fill.
      if (!infoNext.primaryTextLayer.text) {
        infoNext.primaryTextLayer.text = { id: textId, body: '', metadata: {} };
      }
      if (m.textOps.length) applyTextEditsLocally(next, textId, m.textOps, vocabs);
      pushAlignmentToken(infoNext, { ...m.segment });
      if (m.seeded) infoNext.sentenceTokenLayer.tokens = m.seeded.map((s) => ({ ...s }));
      showSentenceCuts(infoNext, textId, m.cuts);
      showPlaceholders(infoNext, placeholders);
      showWordTimes(infoNext, wordTimes);
    };
    const tokenizeLayer = tokenizeLayerOf(info);
    const send = (m, base) =>
      this._client.batched(async (b) => {
        // A text not made yet is made with the body the edits give it.
        // Otherwise the text write claims the document's version beside its
        // base: a batch checks the version at the first write that claims
        // one, and the token after it claims the version from before the
        // batch.
        if (newText) {
          const body = applyTextOps(planned.body, m.textOps);
          this._ensureText(b, { id: newText, body }, { tokenizeLayer });
        } else if (m.textOps.length) {
          b.texts.update(textId, m.textOps, undefined, { base, versioned: true, tokenizeLayer });
        }
        // Under the ids shown, so a resend of a lost answer names the same rows.
        b.tokens.create(
          alignmentLayerId,
          textId,
          m.segment.begin,
          m.segment.end,
          undefined,
          m.segment.metadata,
          undefined,
          { id: m.segment.id },
        );
        if (m.seeded) {
          b.tokens.bulkCreate(
            m.seeded.map((s) => ({
              id: s.id,
              tokenLayerId: sentenceLayerId,
              text: textId,
              begin: s.begin,
              end: s.end,
            })),
          );
        }
        // Each cut under the id shown, then the new piece's stamp.
        for (const cut of m.cuts) {
          b.tokens.split(settledId(cut.of), cut.at, undefined, {
            id: cut.id,
            ...(cut.keep ? { keep: cut.keep } : {}),
          });
          const ops = newHalfOps(cut.original, cut.metadata);
          if (ops.length) b.tokens.patchMetadata(cut.id, ops);
        }
        // Last, so the results above keep their places.
        sendPlaceholders(b, placeholders);
        sendWordTimes(b, wordTimes);
      });
    let sent = made({ textOps, token, cuts, seeded });
    this._applyRawPatch(show(sent));
    // What is sent, kept outside the send (see `_sendOverSegmentText`).
    const state = {
      planned,
      send: (base) => send(sent, base),
    };
    // A write whose key was sent before with another request, or refused
    // after the client sent it again: it landed when the segment it makes is
    // there.
    const landed = (fresh) => segmentIds(fresh).has(settledId(sent.segment.id));
    const write = async () => {
      // A write that makes the text sends it whole, so there is no base, and
      // is not made again on a refusal: it is read back, and stands when the
      // segment it makes is there.
      const making = newText != null;
      const results = making
        ? await send(sent).catch((err) => this._landedAfterRefusal(err, landed))
        : !textOps.length
          ? await send(sent)
          : await this._sendOverSegmentText(state, {
              replan: (fresh, updated) => {
                const again = replan(fresh, updated);
                if (!again.plan) return again;
                const m = made(again.plan, sent);
                sent = m;
                return {
                  send: (base) => send(m, base),
                  show: () => this._showRead(updated, show(m)),
                };
              },
              landed,
              readOnRefusal: true,
            });
      const at = sent.textOps.length ? 1 : 0;
      if (at) this._heardText(textId, results?.[0]?.body);
      const ids = new Map([[sent.segment.id, createdId(results?.[at])]]);
      if (sent.seeded) {
        const madeIds = createdIds(results?.[at + 1]);
        sent.seeded.forEach((s, i) => ids.set(s.id, madeIds[i]));
      }
      // A cut makes its sentence under the id this page minted.
      for (const cut of sent.cuts) ids.set(cut.id, cut.id);
      if (making) ids.set(textId, createdId(results?.[0]));
      if ([...ids.values()].some((id) => !id)) {
        await this._reloadInSend(); // the batch answered without the ids the patch needs
      } else {
        this._settle(ids);
        // A replayed answer (this send run again, or the client's own resend)
        // carries the body as it was when the write first landed: what is
        // stored now is read once the queue has drained, as is a text made
        // here, whose create answers its id alone (no digest, no words).
        // Otherwise the words the server made are shown from the answer.
        if (making || state.again || wasReplayed(results)) this._reloadOnceDrained();
        else if (at) {
          this._applyRawPatch((next, infoNext) =>
            pushMadeWords(infoNext, textId, results?.[0]?.body),
          );
        }
      }
      await this._rememberSpeaker(speaker);
    };
    return this._queueWrite(label, write, undefined, { recheck });
  },

  // A segment's text changed by a row edit, shown at once: the edits shown
  // on the body (textEdits.js `applyGapsLocally`, which deletes nothing), the
  // segment set over its new text with its metadata patched, and a first
  // sentence when there is none (`seedLength`). The edits go as edits at the
  // caret with the digest of the body they were planned on, in ONE batch
  // with the segment's new extent, its metadata and the sentence. What the
  // edit did to the words inside is the server's to say: the answer's
  // `reshape` is shown (`_showRowAnswer`). A segment typed over whole keeps
  // its token, since the text rules keep a row holding the stretch typed
  // over, while each word typed over whole goes. `replan(fresh)`
  // is as `_showSegmentWrite` has it, its plan with its own `patch`, and so
  // is `recheck`.
  _showRowEdit(
    label,
    {
      textId,
      segmentId,
      gaps,
      extent,
      typed,
      seedLength,
      patch,
      speaker,
      replan,
      recheck = null,
      recount = false,
    },
  ) {
    if (!this._canWrite(label)) return false;
    const info = this.layerInfo;
    const sentenceLayerId = info.sentenceTokenLayer.id;
    const planned = this._plannedText();
    const made = (plan, before = null) => ({
      gaps: plan.gaps,
      extent: plan.extent,
      patch: plan.patch ?? patch,
      seeded:
        plan.seedLength != null
          ? { id: before?.seeded?.id ?? pendingId(), end: plan.seedLength }
          : null,
      // The tokens the edit moved on screen, the last time it was shown.
      changed: new Set(),
    });
    const show = (m) => (next, infoNext) => {
      m.changed = applyGapsLocally(next, textId, m.gaps);
      const segment = (infoNext.alignmentTokenLayer?.tokens || []).find(
        (tok) => settledId(tok.id) === settledId(segmentId),
      );
      if (segment) {
        segment.begin = m.extent.begin;
        segment.end = m.extent.end;
        segment.metadata = mergeMetadata(segment.metadata, m.patch);
      }
      if (m.seeded) {
        infoNext.sentenceTokenLayer.tokens = [
          { id: m.seeded.id, text: textId, begin: 0, end: m.seeded.end },
        ];
      }
    };
    const tokenizeLayer = tokenizeLayerOf(info);
    // Answers where in the batch's results the last text write and the
    // sentences are.
    const send = (m, base) => {
      const id = settledId(segmentId);
      const at = {};
      return this._client
        .batched(async (b) => {
          const patched = Object.keys(m.patch).length > 0;
          b.texts.edit(textId, sidedOps(m.gaps), undefined, {
            base,
            versioned: true,
            tokenizeLayer,
          });
          b.tokens.update(id, m.extent.begin, m.extent.end);
          at.text = 0;
          if (patched) b.tokens.patchMetadata(id, metadataOps(m.patch));
          if (m.seeded) {
            b.tokens.bulkCreate([
              {
                id: m.seeded.id,
                tokenLayerId: sentenceLayerId,
                text: textId,
                begin: 0,
                end: m.seeded.end,
              },
            ]);
            at.seeded = 2 + (patched ? 1 : 0);
          }
        })
        .then((results) => Object.assign(results, { at }));
    };
    let sent = made({ gaps, extent, seedLength });
    // The sole morphemes spelled as their word before the edit, which follow
    // the words it respells (Luke, H17, as a Baseline save).
    const forms = soleForms(this.layerInfo, this.body);
    const values = wordValues(this.layerInfo);
    const respells = (info.primaryTokenLayer?.tokens || []).some(
      (w) => forms.has(w.id) && gaps.some((gap) => gap.start <= w.end && gap.end >= w.begin),
    );
    this._applyRawPatch(show(sent));
    const state = {
      planned,
      send: (base) => send(sent, base),
      recount,
    };
    const write = async () => {
      const results = await this._sendOverSegmentText(state, {
        replan: (fresh, updated) => {
          const again = replan(fresh, updated);
          if (!again.plan) return again;
          const m = made(again.plan, sent);
          sent = m;
          return {
            send: (base) => send(m, base),
            show: () => this._showRead(updated, show(m)),
          };
        },
        // A write whose key was sent before with another request, or refused
        // after the client sent it again: it landed when its segment holds its
        // text.
        landed: (fresh) => {
          const segment = segmentNow(fresh, segmentId);
          return !!segment && cpSlice(bodyOf(fresh), segment.begin, segment.end) === typed;
        },
        readOnRefusal: true,
      });
      if (!results) return; // found stored already
      const at = results.at ?? {};
      const answer = results[at.text ?? 0]?.body;
      this._heardText(textId, answer);
      const ids = new Map();
      if (sent.seeded) {
        const made = createdIds(results[at.seeded])[0];
        if (made) ids.set(sent.seeded.id, made);
      }
      if (ids.size) this._settle(ids);
      // A replayed answer (this send run again, or the client's own resend)
      // carries the body as it was when the write first landed: what is
      // stored now is read once the queue has drained. Now, when the edit
      // respells a word its morpheme's form follows, which goes by the
      // document as stored.
      const shown =
        !state.again &&
        !wasReplayed(results) &&
        this._showRowAnswer(textId, segmentId, sent, answer);
      if (shown || (respells && (await this._reloadLanded()))) {
        await this._followSoleForms(forms);
        await this._stampJoinedValues(values);
      } else if (!respells) {
        this._reloadOnceDrained();
      }
      await this._rememberSpeaker(speaker);
    };
    return this._queueWrite(label, write, undefined, { recheck });
  },

  // The refusal of a write whose times were chosen on the recording `seen`
  // (`recordingOf` the document when it was made), when the document as
  // stored, `raw`, holds another recording or none. Null when it holds that
  // one, or there was none. `what` is what goes unsaved ("Segment"), a key of
  // NOT_SAVED, and the name the Media tab is given (`takeRecordingRefusal`).
  //
  // The refusal is always said once, as the Media tab's notice of the change
  // says it ("Recording replaced / Replaced elsewhere. Segment not saved."),
  // so it is `reported`: the write's own failure makes no toast or banner.
  // While a Media tab watches the recording (`watchRecording`) and the page
  // still shows `seen`, that tab's notice of the change takes it
  // (`takeRecordingRefusal`), and a tab that goes before it does says it as
  // it goes. Otherwise the document says it now (`onError`).
  _recordingRefusal(seen, raw, what) {
    const now = recordingOf(raw);
    if (!seen || seen === now) return null;
    const message = recordingRefusalText(what, !!now);
    const refused = {
      url: now,
      what,
      message,
      title: now ? t('Recording replaced') : t('Recording deleted'),
    };
    if (this._recordingWatchers > 0 && recordingOf(this._raw) === seen) {
      this._recordingRefused = refused;
    } else {
      this._sayRecordingRefusal(refused);
    }
    return Object.assign(new Error(message), { changedElsewhere: true, reported: true });
  },

  _sayRecordingRefusal(refused) {
    console.error(`${refused.title}: ${refused.message}`);
    this.onError?.(refused.message, null, refused.title);
  },

  // The `recheck` of a write whose times were chosen on the recording `seen`
  // (DocumentModel `_queueWrite`): asked when the write is to go on a newer
  // version, it refuses the write when the recording is another one now.
  _sameRecording(seen, what) {
    return (fresh) => this._recordingRefusal(seen, fresh.raw, what) ?? true;
  },

  /**
   * A Media tab draws the notice of a change to the recording while it is
   * shown: a write refused for that change is left for it to say
   * (`takeRecordingRefusal`). Answers the release, which says a refusal
   * still untaken when the last tab goes.
   */
  watchRecording() {
    this._recordingWatchers = (this._recordingWatchers ?? 0) + 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this._recordingWatchers -= 1;
      if (this._recordingWatchers > 0 || !this._recordingRefused) return;
      const refused = this._recordingRefused;
      this._recordingRefused = null;
      this._sayRecordingRefusal(refused);
    };
  },

  /**
   * What a write refused because the recording changed left unsaved
   * ("Segment"), for the Media tab's notice of the change to the recording
   * now at `url`, or null. Answered once.
   */
  takeRecordingRefusal(url) {
    const refused = this._recordingRefused;
    this._recordingRefused = null;
    if (!refused) return null;
    if (refused.url === (url ?? null)) return refused.what;
    // Refused for a recording since changed again: said on its own.
    this._sayRecordingRefusal(refused);
    return null;
  },

  // The answer to a row edit's text write shown: what it did to the tokens
  // and what hangs off them (plaid-ui `applyReshape`), and the segment over
  // the extent the batch set after it. Only when the page shows exactly the
  // body the answer has, with no edit queued behind, and every token the
  // edit moved on screen is one the answer names. Answers whether it was
  // shown: the document is to be read otherwise.
  _showRowAnswer(textId, segmentId, sent, answer) {
    const reshape = answer?.reshape;
    const text = this.layerInfo.primaryTextLayer?.text;
    const named = new Set([
      ...(reshape?.tokens ?? []).map((tok) => tok.id),
      ...(reshape?.deleted?.tokens ?? []),
      settledId(segmentId),
    ]);
    const guessed = [...sent.changed].some((id) => !named.has(settledId(id)));
    if (!reshape || guessed || this._queuedBehind() || text?.body !== answer.body) return false;
    this._applyRawPatch((next, infoNext, vocabs) => {
      Object.assign(next, applyReshape(next, textId, answer));
      reshapeVocabLinks(vocabs, reshape);
      const segment = (getIgtLayerInfo(next).alignmentTokenLayer?.tokens || []).find(
        (tok) => settledId(tok.id) === settledId(segmentId),
      );
      if (segment) {
        segment.begin = sent.extent.begin;
        segment.end = sent.extent.end;
      }
    });
    return true;
  },

  // The body the next text write is planned on, as this copy has it now, and
  // the digest the server gave for exactly that body. The digest is null when
  // an edit made here since changed the body (textEdits.js), until the
  // server's answer to it gives the new one (`_heardText`).
  // `reads`, how many times the page had read the document by then.
  _plannedText() {
    const text = this.layerInfo.primaryTextLayer?.text;
    return { body: text?.body ?? '', digest: text?.digest ?? null, reads: this._reads ?? 0 };
  },

  // The `base` for a write planned on `planned`, at the moment it is sent:
  // the digest read with that body, else the one the server answered the last
  // text write here with, when that write left exactly that body. The write
  // queue sends in order, so a write made while the one before it was on its
  // way was planned on the body that one makes. Null when neither is known.
  _segmentBase(planned) {
    if (planned.digest) return planned.digest;
    const heard = this._lastText;
    return heard && heard.body === planned.body ? heard.digest : null;
  },

  // The server's answer to a text write: the body it stored and its digest.
  // The copy on screen takes the digest when its body is that body (no edit
  // made since is shown on top of it). The same patch shown again over a
  // later read sets it only on the same body, whose digest it is.
  _heardText(textId, answer) {
    const { body, digest } = answer ?? {};
    if (typeof body !== 'string' || typeof digest !== 'string') return;
    this._lastText = { body, digest };
    const text = this.layerInfo.primaryTextLayer?.text;
    if (text?.id !== textId || text.body !== body || text.digest === digest) return;
    this._applyRawPatch((next) => {
      const text = (next.textLayers || []).find((tl) => tl.text?.id === textId)?.text;
      if (text && text.body === body) text.digest = digest;
    });
  },

  // Send a write over one segment's text. `state` is what is sent, kept by
  // the caller outside its send, so a send run again after its answer was lost
  // (the queue sends it again until it is answered) sends exactly
  // the request that was lost, under the same keys, and is answered from what
  // it stored:
  // - `planned`: the body the write was planned on and its digest.
  // - `send(base)`: the write, with the digest of that body.
  // - `base` and `keys`, set here: the digest it goes with and the key seed
  //   of its requests (`underKeys`). A plan made again takes new keys.
  // - `again`, set here: the request was sent under these keys before, so
  //   its answer may be the first one's, replayed, with the body as it was
  //   then. The caller has the document read once the queue has drained.
  //
  // When the server refuses it as changed elsewhere (409, or a row it names is
  // gone), or that body's digest is not known, the document is read, put on
  // screen with the edits queued behind shown on top, and
  // `replan(fresh, updated)` goes by the segment on it (`fresh` its layers):
  // `{ conflict }` refuses the write unsent, `{ refusal }` refuses it unsent
  // with that error, `{ landed: true }` finds it stored already, and anything
  // else is the write made again, whose `show()`
  // puts it on screen and whose `send(base)` goes once, with the digest read.
  // A request refused because its key was sent before with another one is read
  // back too: `landed(fresh)` says whether the write is stored, and otherwise
  // it is made again. With `readOnRefusal`, any other refusal is read back
  // the same way: a send under these keys may have landed with its answer
  // lost, sent by the client inside its own resend, whatever the refusal of
  // the resend says (a 500, a 403), and it has when `landed(fresh)`. Answers
  // the batch's results, null when it was found stored.
  async _sendOverSegmentText(state, { replan, landed = null, readOnRefusal = false }) {
    if (!state.keys) {
      // Planned before the page last read the document, or asked about less
      // than it now deletes (`recount`): not sent as planned, but read and
      // made again, where what it deletes is counted (REV-G1-1). The version
      // the read learned would otherwise let it past the server's check.
      const stale = state.recount || state.planned.reads !== (this._reads ?? 0);
      state.base = stale ? null : this._segmentBase(state.planned);
      state.keys = this._client.keySeed?.() ?? null;
    } else {
      state.again = true;
    }
    let reused = false;
    let refusal = null;
    if (state.base) {
      try {
        return await this._sendSegmentBatch(state);
      } catch (err) {
        reused = isKeyReused(err);
        if (!reused && !isChangedElsewhere(err)) {
          if (!readOnRefusal || !landed) throw err;
          return this._landedAfterRefusal(err, landed);
        }
        refusal = err;
      }
    }
    // A read that fails after a refusal (the document deleted meanwhile,
    // whose read is refused 403) is said as the refusal, changed or removed
    // elsewhere, not as the read's own error (H2-1-3).
    let updated;
    try {
      updated = await this._fetch();
    } catch (err) {
      if (refusal && !isUnreachable(err) && !isUnknownOutcome(err)) throw refusal;
      throw err;
    }
    await this._adoptReload(updated);
    const fresh = getIgtLayerInfo(updated);
    const again = reused && landed?.(fresh) ? { landed: true } : replan(fresh, updated);
    if (again.landed) {
      this._showRead(updated, null, { landed: true });
      return null;
    }
    if (again.refusal) {
      this._showRead(updated);
      throw again.refusal;
    }
    if ('conflict' in again) {
      this._showRead(updated);
      throw textConflict(again.conflict);
    }
    again.show();
    state.send = again.send;
    state.base = fresh.primaryTextLayer?.text?.digest ?? null;
    state.keys = this._client.keySeed?.() ?? null;
    state.again = false;
    return this._sendSegmentBatch(state);
  },

  // A write refused with `err` read back: a send under its keys may have
  // landed with its answer lost, sent by the client inside its own resend,
  // whatever the refusal of the resend says (a 500, a 403). When
  // `landed(fresh)` finds it stored, what was read is shown and the answer is
  // null. Otherwise, and for a lost answer, which the queue sends again, it
  // is refused with `err`.
  async _landedAfterRefusal(err, landed) {
    if (isUnknownOutcome(err)) throw err;
    let updated;
    try {
      updated = await this._fetch();
    } catch {
      throw err;
    }
    if (!landed(getIgtLayerInfo(updated))) throw err;
    await this._adoptReload(updated);
    this._showRead(updated, null, { landed: true });
    return null;
  },

  // `state.send(state.base)` under `state.keys`.
  async _sendSegmentBatch(state) {
    return underKeys(this._client, state.keys, () => state.send(state.base));
  },

  // From inside a send: `updated`, just read, on screen, with `producer` (the
  // write being made again) and then the edits queued behind shown on top, as
  // `_reloadInSend` does. When it holds what someone else wrote, those edits
  // are judged as after a conflict. `landed`: the write was found stored, so
  // one version of what was read is its own.
  _showRead(updated, producer = null, { landed = false } = {}) {
    const elsewhere = this._wroteElsewhere(updated, landed ? 1 : 0);
    this._showUnsent(producer ? this._patched(updated, producer) : updated, {
      recheck: elsewhere,
      keep: elsewhere,
    });
    if (this._queuedBehind()) this._reloadOnceDrained();
  },
};
