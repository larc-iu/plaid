// Mutation mixin: sentence-boundary operations. See IgtDocument.js for the
// `this` API (_queueWrite, _applyRawPatch, _reload, layerInfo, body, etc.).
//
// The Sentences token layer is `:partitioning` — its tokens must tile
// `[0, body.length)` with no gaps and no overlaps — and it is the ROOT of the
// token nesting (words nest in sentences, morphemes in words), so deleting a
// sentence token cascades to every word and morpheme inside it. `merge` and
// `split` are partition- and nesting-preserving and are the only boundary
// edits used here; `clearSentences` is a merge of everything into the first.

import { mergeMetadata, metadataOps, MAX_BATCH_OPS } from '@larc-iu/plaid-client';
import {
  newHalfMetadata,
  newHalfOps,
  survivingProvenance,
  survivorPatch,
} from '../tokenReshape.js';
import { reparentSpans } from './reparent.js';
import { applyMergeRules, sendJoinedStamps } from '../igtConstraints.js';
import { pendingId, settledId } from '@ui/domain/pendingIds.js';
import { notSetUp } from '@ui/domain/setupGuard.js';
import { t, msg } from '@ui/lib/i18n.js';
import { countSplitLoss, dropRelations } from '@ui/domain/annotationLoss.js';
import { chunk } from '../bulk.js';
import { collectMweLinks } from '../mwe.js';
import { linkEndOn } from '../sentenceLinks.js';

// What a merge of `goneId` into `keptId` does to the sentence links, so the
// merged sentence keeps the links of both. When only the merged-away sentence
// has a link end, the server moves it to the survivor with its links, and
// nothing is written for it. When both have one, each relation on the
// merged-away end is pointed at the survivor's end in the merge's own batch,
// and the end goes. A relation that would then join the survivor to itself,
// or repeat one the survivor holds (same ends, same label), is deleted.
// `{goneEnd, keptEnd, moves: [{id, end: 'source'|'target'}], drops: [id]}`,
// or null when there is nothing to write.
const planLinkMerge = (info, keptId, goneId) => {
  const ends = info.sentenceLinkEnds;
  const gone = linkEndOn(ends, goneId);
  const kept = linkEndOn(ends, keptId);
  if (!gone || !kept) return null;
  const relations = info.sentenceLinks?.relations || [];
  const at = (id) => (id === gone.id ? kept.id : id);
  const held = new Set(
    relations
      .filter((r) => r.source !== gone.id && r.target !== gone.id)
      .map((r) => `${r.source}\u0000${r.target}\u0000${r.value}`),
  );
  const moves = [];
  const drops = [];
  for (const r of relations) {
    if (r.source !== gone.id && r.target !== gone.id) continue;
    const source = at(r.source);
    const target = at(r.target);
    const key = `${source}\u0000${target}\u0000${r.value}`;
    if (source === target || held.has(key)) {
      drops.push(r.id);
      continue;
    }
    held.add(key);
    if (r.source === gone.id) moves.push({ id: r.id, end: 'source' });
    if (r.target === gone.id) moves.push({ id: r.id, end: 'target' });
  }
  return { goneEnd: gone.id, keptEnd: kept.id, moves, drops };
};

// The same merge shown at once: `plan` as planLinkMerge gave it, and the
// server's move of a lone merged-away end to the survivor.
const mergeLinkEnds = (infoNext, keptId, goneId, plan) => {
  const ends = infoNext.sentenceLinkEnds;
  if (!plan) {
    const gone = linkEndOn(ends, goneId);
    if (gone) gone.tokens = [keptId];
    return;
  }
  ends.spans = ends.spans.filter((sp) => sp.id !== plan.goneEnd);
  const links = infoNext.sentenceLinks;
  if (!links?.relations) return;
  const dropped = new Set(plan.drops);
  links.relations = links.relations.filter((r) => !dropped.has(r.id));
  for (const m of plan.moves) {
    const r = links.relations.find((x) => x.id === m.id);
    if (r) r[m.end] = plan.keptEnd;
  }
};

// The sentence spans a reset deletes: every value on one of `sentenceIds`,
// and every sentence's link end, which takes its links with it.
const sentenceSpanIds = (info, sentenceIds) =>
  [
    ...(info.spanLayers?.sentence || []),
    ...(info.sentenceLinkEnds ? [info.sentenceLinkEnds] : []),
  ].flatMap((sl) =>
    (sl.spans || [])
      .filter((sp) => (sp.tokens || []).some((tok) => sentenceIds.has(tok)))
      .map((sp) => sp.id),
  );

/**
 * Can Reset to single sentence go out as ONE batch for this layer info? It is
 * one bulk delete per chunk of sentence spans and one merge per sentence after
 * the first. A longer document cannot, and is told to be split instead: a batch
 * past MAX_BATCH_OPS (plaid-core's max-batch-ops) goes as several requests,
 * which do not land together.
 */
export const clearSentencesFits = (info) => {
  const tokens = info?.sentenceTokenLayer?.tokens || [];
  if (tokens.length <= 1) return true;
  const spans = sentenceSpanIds(info, new Set(tokens.map((tok) => tok.id)));
  return chunk(spans).length + tokens.length - 1 <= MAX_BATCH_OPS;
};

// How many of an MWE's words are drawn under `sentences`, as derive.js
// attachMwes draws them: the words in the sentence of its first word, when
// there are two or more, else none.
const mweWordsDrawn = (tokenIds, beginOf, sentences) => {
  const homes = tokenIds
    .filter((id) => beginOf.has(id))
    .map((id) => sentences.find((s) => s.begin <= beginOf.get(id) && beginOf.get(id) < s.end))
    .filter(Boolean);
  if (!homes.length) return 0;
  const home = homes.reduce((a, s) => (s.begin < a.begin ? s : a));
  const here = homes.filter((s) => s === home).length;
  return here >= 2 ? here : 0;
};

/**
 * The writes of sentence splits shown by `_showSentenceSplit`, on the batch
 * `b`: the splits first, each under the id this page minted for its right
 * half, so a later split of that half and the metadata of both can name it,
 * then each half's metadata.
 */
export const sendSentenceSplits = (b, splits) => {
  for (const s of splits) {
    b.tokens.split(settledId(s.leftId), s.charPos, undefined, { id: s.rightId });
  }
  for (const s of splits) {
    if (s.leftPatch) b.tokens.patchMetadata(settledId(s.leftId), metadataOps(s.leftPatch));
    const rightOps = newHalfOps(s.original, s.rightMetadata);
    if (rightOps.length) b.tokens.patchMetadata(s.rightId, rightOps);
  }
};

// Shown where it is used: t(TOO_MANY_SENTENCES).
export const TOO_MANY_SENTENCES = msg(
  'This document has too many sentences to reset. Split it into shorter documents.',
);

export const sentenceMutations = {
  async mergeSentence(sentenceId) {
    const info = this.layerInfo;
    const sentenceTokens = info.sentenceTokenLayer?.tokens || [];
    const sentence = sentenceTokens.find((s) => s.id === sentenceId);
    if (!sentence) {
      this.refuse(t('Sentence not found'));
      return false;
    }
    const prev = sentenceTokens.find((s) => s.end === sentence.begin);
    if (!prev) {
      this.refuse(t('Cannot merge: no previous sentence'));
      return false;
    }
    const label = msg('Failed to merge sentence');
    if (!this._canWrite(label)) return false;
    const send = this._showSentenceMerge(prev, sentence);
    return this._queueWrite(label, () => this._client.batched(async (b) => send(b)));
  },

  // The merge of `sentence` into `prev`, the sentence right before it,
  // shown: `prev` keeps its id, covers both, and takes the other's values and
  // links. Answers the merge's writes, to queue on a batch.
  _showSentenceMerge(prev, sentence) {
    const info = this.layerInfo;
    const sentenceId = sentence.id;
    // See domain/tokenReshape.js: the survivor takes on the provenance of
    // whichever side most needs review, so a machine-made sentence boundary
    // is not absorbed into a hand-made neighbour.
    const inherited = survivingProvenance([prev.metadata, sentence.metadata]);
    const patch = survivorPatch(prev.metadata, inherited, (m) => this.reshapeStamp(m));
    // What each field had on each side, for the server's join: prev's own
    // annotation stays and takes the merged-away one's value after its own.
    const onlyOn = (tokens, id) => Array.isArray(tokens) && tokens.length === 1 && tokens[0] === id;
    const own = { spans: new Set(), links: new Set() };
    const beginOf = new Map();
    for (const sl of info.spanLayers?.sentence || []) {
      for (const sp of sl.spans || []) {
        if (onlyOn(sp.tokens, prev.id)) {
          own.spans.add(sp.id);
          beginOf.set(sp.id, prev.begin);
        } else if (onlyOn(sp.tokens, sentenceId)) beginOf.set(sp.id, sentence.begin);
      }
    }
    const linkPlan = planLinkMerge(info, prev.id, sentenceId);
    // The fields the merge joins a value into, stamped as a contributor's
    // edit when the writer is one (stampJoinedSpan).
    const joined = new Set();
    this._applyRawPatch((next, infoNext) => {
      const tokens = infoNext.sentenceTokenLayer?.tokens;
      if (!Array.isArray(tokens)) return;
      const p = tokens.find((tok) => tok.id === prev.id);
      if (p) {
        p.end = sentence.end;
        if (patch) p.metadata = mergeMetadata(p.metadata || {}, patch);
      }
      infoNext.sentenceTokenLayer.tokens = tokens.filter((tok) => tok.id !== sentenceId);
      // Server reparents the merged-away sentence's spans (translation, notes,
      // …) onto prev (token.clj merge-tokens); mirrored here. Its layer rules
      // then join two values of one field into prev's own annotation in the
      // same transaction, which the screen shows too: left as two, the field
      // showed one value while the server held both, and the next edit of it
      // wrote over the other's.
      reparentSpans(infoNext.spanLayers?.sentence, new Set([sentenceId]), prev.id);
      for (const sp of applyMergeRules(infoNext, null, prev.id, beginOf, own, 'sentence')) {
        joined.add(this.stampJoinedSpan(sp));
      }
      mergeLinkEnds(infoNext, prev.id, sentenceId, linkPlan);
    });
    return (b) => {
      // The merged-away sentence's links first, onto the survivor's end.
      if (linkPlan) {
        if (linkPlan.drops.length) b.relations.bulkDelete(linkPlan.drops.map(settledId));
        for (const m of linkPlan.moves) {
          const to = settledId(linkPlan.keptEnd);
          if (m.end === 'source') b.relations.setSource(settledId(m.id), to);
          else b.relations.setTarget(settledId(m.id), to);
        }
        b.spans.delete(settledId(linkPlan.goneEnd));
      }
      b.tokens.merge(settledId(prev.id), settledId(sentenceId));
      if (patch) b.tokens.patchMetadata(settledId(prev.id), metadataOps(patch));
      sendJoinedStamps(b, joined, this.joinedSpanStamp);
    };
  },

  async splitSentence(charPos) {
    return this.splitSentencesAt([charPos], { quiet: false });
  },

  // What splitting sentences at `positions` deletes, counted on every layer:
  // the relations a layer rule keeps inside one sentence whose ends a split
  // puts in different sentences. Positions are taken as splitSentencesAt
  // takes them, each split seen by the next, so a relation two splits cut is
  // counted once. A position that splits nothing counts nothing.
  // Also the multi-word expressions the splits show less of, which are not
  // deleted: `hiddenMwes` are left with fewer than two words in the
  // sentence of their first word and are not drawn, `partialMwes` are drawn
  // over fewer words (derive.js attachMwes). Merging the sentences again
  // shows them whole.
  // {annotations, links, hiddenMwes, partialMwes}.
  sentenceSplitLoss(positions) {
    const info = this.layerInfo;
    const sentenceLayer = info.sentenceTokenLayer;
    const total = { annotations: 0, links: 0, hiddenMwes: 0, partialMwes: 0 };
    if (!sentenceLayer?.id) return total;
    const layers = info.primaryTextLayer?.tokenLayers || [];
    const words = info.primaryTokenLayer?.tokens || [];
    const before = [...(sentenceLayer.tokens || [])];
    let sentences = before;
    for (const charPos of [...new Set(positions)].sort((a, b) => a - b)) {
      const containing = sentences.find((s) => s.begin < charPos && charPos < s.end);
      if (!containing || words.some((w) => w.begin < charPos && charPos < w.end)) continue;
      const view = layers.map((tl) =>
        tl.id === sentenceLayer.id ? { ...tl, tokens: sentences } : tl,
      );
      const loss = countSplitLoss(view, containing.id, charPos);
      total.annotations += loss.annotations;
      total.links += loss.links;
      sentences = sentences
        .filter((s) => s !== containing)
        .concat(
          { ...containing, end: charPos },
          { id: `${containing.id}@${charPos}`, begin: charPos, end: containing.end },
        );
    }
    if (sentences === before) return total;
    const beginOf = new Map(words.map((w) => [w.id, w.begin]));
    for (const mwe of collectMweLinks(this.vocabularies)) {
      const was = mweWordsDrawn(mwe.tokenIds, beginOf, before);
      const is = mweWordsDrawn(mwe.tokenIds, beginOf, sentences);
      if (is >= was) continue;
      if (is === 0) total.hiddenMwes += 1;
      else total.partialMwes += 1;
    }
    return total;
  },

  // Split sentences at several positions in ONE operation, each split seen
  // by the next: a later position inside a sentence an earlier one already
  // split lands in the new right half, which the local patch has by then.
  // Positions are taken in order and a position that no longer splits
  // anything (a sentence already begins there, or it falls inside a word) is
  // passed over, or refused when the caller is not quiet. Every new
  // sentence shows at once.
  async splitSentencesAt(positions, { quiet = true } = {}) {
    const sorted = [...new Set(positions)].sort((a, b) => a - b);
    if (!sorted.length) return false;
    const label =
      sorted.length === 1 && !quiet
        ? msg('Failed to split sentence')
        : msg('Failed to split sentences');
    if (!this._canWrite(label)) return false;
    const splits = [];
    for (const charPos of sorted) {
      const containing = this._sentenceToSplitAt(charPos, { quiet });
      if (!containing) continue;
      splits.push(this._showSentenceSplit(containing, charPos));
    }
    if (!splits.length) return false;
    // One batch (`sendSentenceSplits`).
    return this._queueWrite(label, async () => {
      await this._client.batched(async (b) => sendSentenceSplits(b, splits));
      this._settle(new Map(splits.map((s) => [s.rightId, s.rightId])));
    });
  },

  _sentenceToSplitAt(charPos, { quiet = false } = {}) {
    const sentenceTokens = this.layerInfo.sentenceTokenLayer?.tokens || [];
    const containing = sentenceTokens.find((s) => s.begin <= charPos && charPos < s.end);
    if (!containing) {
      if (!quiet) this.refuse(t('No sentence contains the split position'));
      return null;
    }
    if (charPos === containing.begin) {
      if (!quiet) this.refuse(t('Cannot split at the first character of a sentence'));
      return null;
    }
    // A word belongs to one sentence. A cut through it would split its
    // morphemes and leave both halves with no form or gloss.
    const words = this.layerInfo.primaryTokenLayer?.tokens || [];
    if (words.some((w) => w.begin < charPos && charPos < w.end)) {
      if (!quiet) this.refuse(t('Cannot split a sentence inside a word'));
      return null;
    }
    return containing;
  },

  // One split, shown: the left half keeps the sentence's identity and the
  // right half is new, under a pending id. Answers what the send needs.
  _showSentenceSplit(containing, charPos) {
    // Both halves of a split carry the same mark: see domain/tokenReshape.js.
    const leftPatch = survivorPatch(containing.metadata, {}, (m) => this.reshapeStamp(m));
    const rightMetadata = newHalfMetadata(containing.metadata, (m) => this.reshapeStamp(m));
    const rightId = pendingId();
    this._applyRawPatch((next, infoNext) => {
      const tokens = infoNext.sentenceTokenLayer?.tokens;
      if (!Array.isArray(tokens)) return;
      // The relations a layer rule keeps inside one sentence that the new
      // break cuts go in the split's own transaction, whoever made them, so
      // they leave this copy with it: a later count must not find them
      // (REV-N5-APPS R3).
      const layers = infoNext.primaryTextLayer?.tokenLayers || [];
      dropRelations(layers, countSplitLoss(layers, containing.id, charPos).relationIds);
      const s = tokens.find((tok) => tok.id === containing.id);
      if (s) {
        s.end = charPos;
        if (leftPatch) s.metadata = mergeMetadata(s.metadata || {}, leftPatch);
      }
      tokens.push({
        id: rightId,
        begin: charPos,
        end: containing.end,
        ...(rightMetadata ? { metadata: rightMetadata } : {}),
      });
      tokens.sort((a, b) => a.begin - b.begin);
    });
    return {
      leftId: containing.id,
      rightId,
      charPos,
      leftPatch,
      rightMetadata,
      original: containing.metadata,
    };
  },

  // Reset to a single sentence spanning the whole text. Sentence tokens are
  // merged into the first one (a bulkDelete + bulkCreate would cascade-delete
  // every nested word and morpheme). Sentence-scope spans (translations, …)
  // are deleted, as the confirm dialog promises: a merge would otherwise
  // reparent them all onto the survivor.
  async clearSentences() {
    const info = this.layerInfo;
    const sentenceLayer = info.sentenceTokenLayer;
    const sentenceTokens = [...(sentenceLayer?.tokens || [])].sort((a, b) => a.begin - b.begin);
    if (!sentenceLayer?.id) {
      this.refuse(notSetUp('Sentence layer not configured'));
      return false;
    }
    if (sentenceTokens.length === 0) return false;
    const label = msg('Failed to clear sentences');
    if (!this._canWrite(label)) return false;
    // One batch or nothing: split past the cap, a failure after the first
    // part would leave the translations deleted and the sentences half merged.
    if (!clearSentencesFits(info)) {
      this.refuse(t(TOO_MANY_SENTENCES));
      return false;
    }

    const first = sentenceTokens[0];
    const last = sentenceTokens[sentenceTokens.length - 1];
    const sentenceIds = new Set(sentenceTokens.map((s) => s.id));
    const spanIds = sentenceSpanIds(info, sentenceIds);
    const gone = new Set(spanIds);
    // The one sentence left is stamped as any sentence merge's survivor.
    const patch = survivorPatch(
      first.metadata,
      survivingProvenance(sentenceTokens.map((s) => s.metadata)),
      (m) => this.reshapeStamp(m),
    );
    this._applyRawPatch((next, infoNext) => {
      const layer = infoNext.sentenceTokenLayer;
      const keep = (layer.tokens || []).find((tok) => tok.id === first.id);
      if (keep) keep.end = last.end;
      if (keep && patch) keep.metadata = mergeMetadata(keep.metadata, patch);
      layer.tokens = keep ? [keep] : [];
      (infoNext.spanLayers?.sentence || []).forEach((sl) => {
        if (Array.isArray(sl.spans)) sl.spans = sl.spans.filter((sp) => !gone.has(sp.id));
      });
      const ends = infoNext.sentenceLinkEnds;
      if (Array.isArray(ends?.spans)) ends.spans = ends.spans.filter((sp) => !gone.has(sp.id));
      const links = infoNext.sentenceLinks;
      if (Array.isArray(links?.relations)) {
        links.relations = links.relations.filter((r) => !gone.has(r.source) && !gone.has(r.target));
      }
    });
    return this._queueWrite(label, () =>
      this._client.batched(async (b) => {
        for (const part of chunk(spanIds)) b.spans.bulkDelete(part.map(settledId));
        // Sequential merges into the first sentence in begin-order; the server
        // processes batch ops in order, so each merge sees the widened extent.
        for (let i = 1; i < sentenceTokens.length; i++) {
          b.tokens.merge(settledId(first.id), settledId(sentenceTokens[i].id));
        }
        if (patch) b.tokens.patchMetadata(settledId(first.id), metadataOps(patch));
      }),
    );
  },
};
