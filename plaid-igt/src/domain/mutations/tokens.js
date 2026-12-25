// Mutation mixin: word-token operations. See IgtDocument.js for the `this`
// API (_queueWrite, _applyRawPatch, _reload, layerInfo, body, etc.).
//
// The first two methods below, updateOrthography and splitToken, are the
// canonical template for the mutation
// mixins. Conventions to follow:
//
// - Every edit shows before the server answers, creates included. Validate
//   inputs (id lookups, layer presence) first: guard failures use
//   `refuse(message) + return false`. Then `_canWrite(label)`, the patch
//   (`_applyRawPatch`), and `_queueWrite(label, send)` with the server
//   calls, which runs after any write still in flight.
// - A row the edit creates goes in under a pending id and `_settle` swaps
//   the server's in (see mutations/pending.js). The send names every id
//   through `settledId`: an edit made while an earlier one was queued can
//   hold that one's pending ids. Ids handed in are settled on the way in
//   (see the end of IgtDocument.js).
// - Inside `_applyRawPatch((next, info, vocabs) => ...)`, re-resolve
//   layers/tokens via `info` — captured outer references point into the
//   OLD raw doc and mutating through them is a real bug.
// - Inside `_client.batched(async (b) => ...)`, every write goes on `b`: a
//   write made on `this._client` there leaves the transaction.
// - For batched ops, the order matters: the server runs a batch's ops
//   sequentially, so an op that depends on a prior shift must come AFTER it.
//
// updateOrthography — simplest case: single field update with metadata merge.
// splitToken — complex case: pre-cleanup of dependent tokens, atomic batch
//              with returned id, multi-step optimistic patch.

import {
  tokenizeText,
  findUntokenizedRanges,
  getIgnoredTokensConfig,
  validateTokenization,
} from '../../utils/tokenizationUtils.js';
import {
  applyMetadataOps,
  mergeMetadata,
  metadataOps,
  createdId,
  createdIds,
  wasReplayed,
  sameStoredValue,
  FORM_PROBS_KEY,
  retypedSegmentStamps,
} from '@larc-iu/plaid-client';
import {
  newHalfMetadata,
  newHalfOps,
  survivingProvenance,
  survivorPatch,
} from '../tokenReshape.js';
import { reparentSpans, reparentVocabLinks } from './reparent.js';
import { applyMergeRules, sendJoinedStamps } from '../igtConstraints.js';
import { applyTextEditsLocally, removeTokensLocally } from '../textEdits.js';
import {
  RESPELL_UNCHANGED,
  respellIgnoredRule,
  respellOps,
  RESPELL_IGNORED,
  respellRefusal,
  respelling,
} from '../respell.js';
import { soleForms } from '../soleMorphemeForms.js';
import { applyReshape } from '@ui/domain/textReshape.js';
import { reshapeVocabLinks } from './document.js';
import { pendingId, settledId } from '@ui/domain/pendingIds.js';
import { notSetUp } from '@ui/domain/setupGuard.js';
import { t, msg } from '@ui/lib/i18n.js';
import { writeLabel } from '@ui/domain/writeLabel.js';
import { builtinRun } from '../builtinVersion.js';
import { isTokenIgnored, orthographyKey, readIgnoredTokens } from '../igtConfig.js';
import { isInvisible } from '@ui/domain/igtWordBreaks.js';
import { cpSlice, cpSlicer } from '@larc-iu/plaid-client';
import { BUILTIN_TOKENIZE_RULE_BASED } from '../serviceDefaults.js';

const findCoincidentMorphemeIds = (morphemeTokens, targets) => {
  if (!Array.isArray(morphemeTokens) || morphemeTokens.length === 0) return [];
  const ranges = new Set(targets.map((tok) => `${tok.begin}-${tok.end}`));
  const ids = [];
  morphemeTokens.forEach((m) => {
    if (ranges.has(`${m.begin}-${m.end}`)) ids.push(m.id);
  });
  return ids;
};

// New word tokens into the local layer, in begin order.
const pushWords = (infoNext, textId, words) => {
  const layer = infoNext.primaryTokenLayer;
  if (!layer) return;
  if (!Array.isArray(layer.tokens)) layer.tokens = [];
  words.forEach((w) => layer.tokens.push({ ...w, text: textId, metadata: {} }));
  layer.tokens.sort((a, b) => a.begin - b.begin);
};

// The tokens a new word over [begin, end) takes in: every token the
// ignored-tokens rule excludes that overlaps it. igt reads such a token as
// text (punctuation ud's Tokenize made, say), so a word made over that text
// takes its place, as it would over untokenized punctuation.
export const absorbedTokens = (info, body, begin, end) => {
  const layer = info.primaryTokenLayer;
  const cfg = readIgnoredTokens(layer?.config);
  return (layer?.tokens || []).filter(
    (tok) =>
      tok.begin < end && tok.end > begin && isTokenIgnored(cpSlice(body, tok.begin, tok.end), cfg),
  );
};

// The tokens a merge of `words` takes in: those absorbedTokens names over the
// merged extent, other than the words themselves.
export const mergeAbsorbs = (info, body, words) => {
  const list = [...(words || [])].sort((a, b) => a.begin - b.begin);
  if (list.length < 2) return [];
  const ids = new Set(list.map((w) => w.id));
  return absorbedTokens(info, body, list[0].begin, list[list.length - 1].end).filter(
    (tok) => !ids.has(tok.id),
  );
};

export const tokenMutations = {
  // Set or update a per-orthography metadata key (`orthographyKey(name)`) on a word
  // token. Orthographies derive from the token's metadata at render time, so
  // the patch is the metadata entry alone.
  async updateOrthography(tokenId, orthographyName, value) {
    const info = this.layerInfo;
    const token = (info.primaryTokenLayer?.tokens || []).find((tok) => tok.id === tokenId);
    if (!token) {
      this.refuse(t('Word not found'));
      return false;
    }
    const label = writeLabel(msg('Failed to update {field}'), { field: orthographyName });
    if (!this._canWrite(label)) return false;
    // The one key, so the token's other metadata is never written from this copy.
    const ops = [{ op: 'set', path: [orthographyKey(orthographyName)], value }];
    this._applyRawPatch((next, infoNext) => {
      const tok = (infoNext.primaryTokenLayer?.tokens || []).find((x) => x.id === tokenId);
      if (tok) tok.metadata = applyMetadataOps(tok.metadata, ops);
    });
    return this._queueWrite(label, () =>
      this._client.tokens.patchMetadata(settledId(tokenId), ops),
    );
  },

  // Respell one word in place (R51, Luke 2026-10-26): the text write Bulk
  // Edit's Respell words sends, for one word, one whole-word replace op
  // (respell.js) with the digest of the text it was made on. The server keeps
  // the word's token, and with it its morphemes, glosses, links, expressions
  // and comments. A word's sole morpheme whose stored form spells the word
  // follows it in the same batch (H17, as a Baseline save), stamped as Bulk
  // Edit stamps a form. Every other morpheme form is left as it is: a form
  // with no `form` key reads the word already. A segment whose text the
  // respelling changes is stamped in the same batch as a Baseline save
  // stamps it (`segmentTextStamp`), so a respelled machine segment counts
  // as checked and a re-run of Transcribe keeps it. Refused (`refuse`) as the box
  // refuses it (respellRefusal), and a spelling that is the word's own sends
  // nothing. A text changed since is read again and respelled when the word
  // still reads as it did, else refused, as Bulk Edit's replan does.
  async respellWord(tokenId, typed) {
    const info = this.layerInfo;
    const textId = info.primaryTextLayer?.text?.id;
    const word = (info.primaryTokenLayer?.tokens || []).find((tok) => tok.id === tokenId);
    if (!textId || !word) return this.refuse(t('Word not found'));
    const old = cpSlice(this.body, word.begin, word.end);
    const refusal = respellRefusal(old, typed, respellIgnoredRule(info));
    if (refusal === RESPELL_UNCHANGED) return true;
    if (refusal) return this.refuse(refusal);
    const value = respelling(typed);
    const label = msg('Failed to respell');
    if (!this._canWrite(label)) return false;
    const sole = soleForms(info, this.body).get(tokenId) ?? null;
    const morpheme = sole
      ? (info.morphemeTokenLayer?.tokens || []).find((m) => m.id === sole.morphemeId)
      : null;
    const formOps = morpheme
      ? [
          { op: 'set', path: ['form'], value },
          ...metadataOps(
            this.valueEditStamp(morpheme.metadata, {
              changes: !sameStoredValue(morpheme.metadata?.form ?? null, value),
              value,
              probsKey: FORM_PROBS_KEY,
            }) || {},
          ),
        ]
      : null;
    const planned = this._plannedText();
    // Each segment the word lies in, as the layer reads it then.
    const segmentsOver = (fresh, w) =>
      retypedSegmentStamps(fresh.alignmentTokenLayer?.tokens, [w], (md) =>
        this.segmentTextStamp(md),
      ).map(({ id, metadata }) => ({ id, metadata: metadataOps(metadata) }));
    const show = (ops, segs) => (next, infoNext, vocabs) => {
      applyTextEditsLocally(next, textId, ops, vocabs);
      for (const seg of infoNext.alignmentTokenLayer?.tokens || []) {
        const hit = segs.find((s) => settledId(s.id) === settledId(seg.id));
        if (hit) seg.metadata = applyMetadataOps(seg.metadata || {}, hit.metadata);
      }
      if (!formOps) return;
      const m = (infoNext.morphemeTokenLayer?.tokens || []).find(
        (x) => settledId(x.id) === settledId(morpheme.id),
      );
      if (m) m.metadata = applyMetadataOps(m.metadata, formOps);
    };
    // A respell never goes without the digest of the text it was made on.
    const send = (ops, segs) => (base) => {
      if (!base)
        throw new Error(t('The saved text could not be read. Reload the page and respell again.'));
      return this._client.batched(async (b) => {
        b.texts.update(textId, ops, undefined, { base, versioned: true });
        if (formOps) b.tokens.bulkUpdate([{ id: settledId(morpheme.id), metadata: formOps }]);
        if (segs.length)
          b.tokens.bulkUpdate(segs.map((s) => ({ id: settledId(s.id), metadata: s.metadata })));
      });
    };
    const opsOn = (w) => respellOps([{ begin: w.begin, end: w.end, new: value }]);
    const ops = opsOn(word);
    const segs = segmentsOver(info, word);
    this._applyRawPatch(show(ops, segs));
    const state = { planned, send: send(ops, segs) };
    const wordIn = (fresh) =>
      (fresh.primaryTokenLayer?.tokens || []).find(
        (tok) => settledId(tok.id) === settledId(tokenId),
      );
    const reads = (fresh, w) => cpSlice(fresh.primaryTextLayer?.text?.body ?? '', w.begin, w.end);
    const write = async () => {
      const results = await this._sendOverSegmentText(state, {
        replan: (fresh, updated) => {
          const w = wordIn(fresh);
          if (!w || reads(fresh, w) !== old) {
            return {
              refusal: Object.assign(
                new Error(t('“{word}” was changed elsewhere. Not respelled.', { word: old })),
                {
                  status: 409,
                  changedElsewhere: true,
                  notice: true,
                },
              ),
            };
          }
          const again = opsOn(w);
          const againSegs = segmentsOver(fresh, w);
          return {
            send: send(again, againSegs),
            show: () => this._showRead(updated, show(again, againSegs)),
          };
        },
        landed: (fresh) => {
          const w = wordIn(fresh);
          return !!w && reads(fresh, w) === value;
        },
        readOnRefusal: true,
      });
      if (!results) return; // found stored already
      const answer = results?.[0]?.body;
      this._heardText(textId, answer);
      const text = this.layerInfo.primaryTextLayer?.text;
      if (
        state.again ||
        wasReplayed(results) ||
        !answer?.reshape ||
        this._queuedBehind() ||
        text?.body !== answer.body
      ) {
        this._reloadOnceDrained();
        return;
      }
      this._applyRawPatch((next, infoNext, vocabs) => {
        Object.assign(next, applyReshape(next, textId, answer));
        reshapeVocabLinks(vocabs, answer.reshape);
      });
    };
    // Stored as written. History and Activity isolate each side of the arrow
    // in a <bdi> where they show it (plaid-ui IsolatedLabel), so a right-to-left
    // respell reads old to new (H16-1, REV-HFT-7).
    return this._queueWrite(label, write, `Respell ${old} → ${value}`);
  },

  // Split a word token at `splitOffset` (relative to token.begin). Wipes any
  // coincident morpheme (same begin/end) in the same atomic batch — the
  // morpheme's analysis is invalidated by the new boundary and the server-
  // side cascade-split would otherwise produce two nonsense morphemes.
  // Returns true on success / false on guard failure or server error.
  async splitToken(tokenId, splitOffset) {
    const info = this.layerInfo;
    const token = (info.primaryTokenLayer?.tokens || []).find((tok) => tok.id === tokenId);
    if (!token) {
      this.refuse(t('Word not found'));
      return false;
    }
    const label = msg('Failed to split token');
    if (!this._canWrite(label)) return false;
    // A split next to whitespace (scissors either side of the space in a word
    // merged over two) goes around the whole run of it, so neither half
    // begins or ends with a space: the right half starts after the run and
    // the left half is trimmed back to its start. Offsets are code points.
    const at = token.begin + splitOffset + 1;
    const cps = Array.from(this.body);
    const ws = (i) => /\s/u.test(cps[i] ?? '');
    let leftEnd = at;
    let rightBegin = at;
    while (leftEnd > token.begin && ws(leftEnd - 1)) leftEnd -= 1;
    while (rightBegin < token.end && ws(rightBegin)) rightBegin += 1;
    if (leftEnd === token.begin || rightBegin === token.end) {
      leftEnd = at;
      rightBegin = at;
    }
    const coincident = (info.morphemeTokenLayer?.tokens || [])
      .filter((m) => m.begin === token.begin && m.end === token.end)
      .map((m) => m.id);
    // What the two halves carry: see domain/tokenReshape.js. The server
    // leaves the left half's metadata alone and gives the right half only the
    // provenance its layer preserves on a split, so both halves are stamped
    // here as one edit, and a transcription of the whole word stays off the
    // right half.
    const leftPatch = survivorPatch(token.metadata, {}, (m) => this.reshapeStamp(m));
    const rightMetadata = newHalfMetadata(token.metadata, (m) => this.reshapeStamp(m));
    const rightId = pendingId();

    const textId = info.primaryTextLayer?.text?.id;
    this._applyRawPatch((next, infoNext, vocabs) => {
      const tok = (infoNext.primaryTokenLayer?.tokens || []).find((x) => x.id === tokenId);
      if (tok) {
        tok.end = leftEnd;
        if (leftPatch) tok.metadata = mergeMetadata(tok.metadata || {}, leftPatch);
      }
      if (infoNext.primaryTokenLayer) {
        if (!Array.isArray(infoNext.primaryTokenLayer.tokens))
          infoNext.primaryTokenLayer.tokens = [];
        infoNext.primaryTokenLayer.tokens.push({
          id: rightId,
          begin: rightBegin,
          end: token.end,
          metadata: rightMetadata ? { ...rightMetadata } : {},
        });
        infoNext.primaryTokenLayer.tokens.sort((a, b) => a.begin - b.begin);
      }
      // The coincident morphemes go with their annotations and links
      // (HUNT-model M5).
      if (coincident.length > 0) removeTokensLocally(next, textId, coincident, vocabs);
    });

    // One batch, the halves' metadata with the split: the right half is made
    // under the id this page minted, so the batch can name it.
    return this._queueWrite(label, async () => {
      const id = settledId(tokenId);
      await this._client.batched(async (b) => {
        if (coincident.length > 0) b.tokens.bulkDelete(coincident.map(settledId));
        b.tokens.split(id, rightBegin, undefined, { id: rightId });
        if (leftEnd < rightBegin) b.tokens.update(id, undefined, leftEnd);
        if (leftPatch) b.tokens.patchMetadata(id, metadataOps(leftPatch));
        const rightOps = newHalfOps(token.metadata, rightMetadata);
        if (rightOps.length) b.tokens.patchMetadata(rightId, rightOps);
      });
      this._settle(new Map([[rightId, rightId]]));
    });
  },

  // Merge a set of word tokens into the earliest-beginning one, which grows
  // to cover the rest. Coincident morphemes (same begin/end as any merged
  // word token) are deleted in the same atomic batch: their analysis is
  // invalidated by the new boundary, same rationale as splitToken.
  async mergeTokens(tokenIds) {
    const ids = tokenIds instanceof Set ? Array.from(tokenIds) : Array.from(tokenIds || []);
    if (ids.length <= 1) return false;
    const info = this.layerInfo;
    const wordTokens = info.primaryTokenLayer?.tokens || [];
    const idSet = new Set(ids);
    const toMerge = wordTokens.filter((tok) => idSet.has(tok.id)).sort((a, b) => a.begin - b.begin);
    if (toMerge.length <= 1) {
      this.refuse(t('Not enough tokens to merge'));
      return false;
    }
    const label = msg('Failed to merge tokens');
    if (!this._canWrite(label)) return false;

    const firstToken = toMerge[0];
    const lastToken = toMerge[toMerge.length - 1];
    const coincident = findCoincidentMorphemeIds(info.morphemeTokenLayer?.tokens || [], toMerge);
    // What the survivor had before the merge, which the server's rules keep
    // over what the merge moves onto it, and where each moved annotation's
    // word began, which orders their values in the join.
    const onlyOn = (tokens, id) => Array.isArray(tokens) && tokens.length === 1 && tokens[0] === id;
    const own = {
      spans: new Set(
        (info.spanLayers?.word || []).flatMap((sl) =>
          (sl.spans || []).filter((sp) => onlyOn(sp.tokens, firstToken.id)).map((sp) => sp.id),
        ),
      ),
      links: new Set(
        Object.values(this._vocabularies || {}).flatMap((v) =>
          (v.vocabLinks || []).filter((l) => onlyOn(l.tokens, firstToken.id)).map((l) => l.id),
        ),
      ),
    };
    const beginOf = new Map();
    for (const sl of info.spanLayers?.word || []) {
      for (const sp of sl.spans || []) {
        const word = toMerge.find((tok) => onlyOn(sp.tokens, tok.id));
        if (word) beginOf.set(sp.id, word.begin);
      }
    }

    // What the survivor carries: see domain/tokenReshape.js. The server keeps
    // its metadata and discards the rest, so merging a hand-made word with a
    // machine-made one would absorb the machine origin and leave a
    // transcription of one word standing for several.
    const inherited = survivingProvenance(toMerge.map((tok) => tok.metadata));
    const patch = survivorPatch(firstToken.metadata, inherited, (m) => this.reshapeStamp(m));
    const removedWordIds = new Set(toMerge.slice(1).map((tok) => tok.id));
    const removedMorphIds = new Set(coincident);
    // Punctuation tokens between the words (ud's, say) read as text here, so
    // the merged word takes their place, as it would over untokenized text.
    const absorbed = mergeAbsorbs(info, this.body, toMerge).map((tok) => tok.id);
    const textId = info.primaryTextLayer?.text?.id;
    // The fields the merge joins a value into, stamped as a contributor's
    // edit when the writer is one (stampJoinedSpan).
    const joined = new Set();

    this._applyRawPatch((next, infoNext, vocabs) => {
      if (absorbed.length) removeTokensLocally(next, textId, absorbed, vocabs);
      if (infoNext.primaryTokenLayer?.tokens) {
        const first = infoNext.primaryTokenLayer.tokens.find((tok) => tok.id === firstToken.id);
        if (first) {
          first.end = lastToken.end;
          if (patch) first.metadata = mergeMetadata(first.metadata || {}, patch);
        }
        infoNext.primaryTokenLayer.tokens = infoNext.primaryTokenLayer.tokens.filter(
          (tok) => !removedWordIds.has(tok.id),
        );
      }
      if (removedMorphIds.size > 0 && infoNext.morphemeTokenLayer?.tokens) {
        infoNext.morphemeTokenLayer.tokens = infoNext.morphemeTokenLayer.tokens.filter(
          (m) => !removedMorphIds.has(m.id),
        );
      }
      // Server reparents word-scope spans + vocab links from the merged-away
      // words onto firstToken (token.clj merge-tokens); mirror that so they
      // don't vanish until the next reload. Morpheme-scope spans/links on the
      // deleted coincident morphemes are cascade-DELETED server-side, so they
      // are correctly left to drop out (orphaned, never rendered).
      reparentSpans(infoNext.spanLayers?.word, removedWordIds, firstToken.id);
      reparentVocabLinks(vocabs, removedWordIds, firstToken.id);
      // The reparent can leave the survivor two annotations in one field and
      // two links. The server's layer rules settle them in the merge's own
      // transaction (igtConstraints.js), and the screen shows the same.
      for (const sp of applyMergeRules(infoNext, vocabs, firstToken.id, beginOf, own)) {
        joined.add(this.stampJoinedSpan(sp));
      }
    });

    return this._queueWrite(label, async () => {
      const first = settledId(firstToken.id);
      await this._client.batched(async (b) => {
        if (coincident.length > 0) b.tokens.bulkDelete(coincident.map(settledId));
        if (absorbed.length > 0) b.tokens.bulkDelete(absorbed.map(settledId));
        // Sequential merges into firstToken in begin-order. The server processes
        // batch ops sequentially, so each merge sees firstToken's widened extent.
        for (let i = 1; i < toMerge.length; i++) {
          b.tokens.merge(first, settledId(toMerge[i].id));
        }
        if (patch) b.tokens.patchMetadata(first, metadataOps(patch));
        sendJoinedStamps(b, joined, this.joinedSpanStamp);
      });
    });
  },

  // Delete a single word token. The server cascades the morpheme deletion
  // (morpheme layer's parent is word); the cascade is mirrored locally.
  async deleteToken(tokenId) {
    const info = this.layerInfo;
    const target = (info.primaryTokenLayer?.tokens || []).find((tok) => tok.id === tokenId);
    if (!target) {
      this.refuse(t('Word not found'));
      return false;
    }
    const label = msg('Failed to delete token');
    if (!this._canWrite(label)) return false;
    const textId = info.primaryTextLayer?.text?.id;
    const morphIds = (info.morphemeTokenLayer?.tokens || [])
      .filter((m) => m.begin === target.begin && m.end === target.end)
      .map((m) => m.id);
    this._applyRawPatch((next, infoNext, vocabs) =>
      removeTokensLocally(next, textId, [tokenId, ...morphIds], vocabs),
    );
    return this._queueWrite(label, () => this._client.tokens.delete(settledId(tokenId)));
  },

  // Create a word token at character range [begin, end). When sentences
  // exist, the range must fit inside one (sentences partition the doc). Text
  // the ignored-tokens rule reads as no word is refused, as Respell refuses it:
  // the word would be stored and never shown.
  async createToken(begin, end) {
    const info = this.layerInfo;
    const primaryTokenLayer = info.primaryTokenLayer;
    const text = info.primaryTextLayer?.text;
    if (!primaryTokenLayer?.id || !text?.id) {
      this.refuse(notSetUp('Token layer is not configured'));
      return false;
    }
    const sentenceTokens = info.sentenceTokenLayer?.tokens || [];
    if (sentenceTokens.length > 0) {
      const fits = sentenceTokens.some((s) => begin >= s.begin && end <= s.end);
      if (!fits) {
        this.refuse(t('Selection must be inside an existing sentence'));
        return false;
      }
    }
    const typed = cpSlice(this.body, begin, end);
    if (isInvisible(typed) || isTokenIgnored(typed, readIgnoredTokens(primaryTokenLayer.config))) {
      this.refuse(t(RESPELL_IGNORED));
      return false;
    }
    const label = msg('Failed to create token');
    if (!this._canWrite(label)) return false;
    const id = pendingId();
    const absorbed = absorbedTokens(info, this.body, begin, end).map((tok) => tok.id);
    this._applyRawPatch((next, infoNext, vocabs) => {
      if (absorbed.length) removeTokensLocally(next, text.id, absorbed, vocabs);
      pushWords(infoNext, text.id, [{ id, begin, end }]);
    });
    const create = (c) =>
      c.tokens.create(primaryTokenLayer.id, text.id, begin, end, undefined, undefined, undefined, {
        id,
      });
    return this._queueWrite(label, async () => {
      if (!absorbed.length) {
        this._settle(new Map([[id, createdId(await create(this._client))]]));
        return;
      }
      await this._client.batched(async (b) => {
        b.tokens.bulkDelete(absorbed.map(settledId));
        create(b);
      });
      this._settle(new Map([[id, id]]));
    });
  },

  // Rule-based tokenize of untokenized body ranges. Returns the count of tokens
  // created (0 = already fully tokenized) on success, or null on failure, so
  // callers can distinguish "nothing to do" from an error (which is toasted
  // here). The new words show at once.
  async tokenize() {
    const info = this.layerInfo;
    const primaryTokenLayer = info.primaryTokenLayer;
    const text = info.primaryTextLayer?.text;
    if (!primaryTokenLayer?.id || !text?.id) {
      this.refuse(notSetUp('Token layer is not configured'));
      return null;
    }
    const body = this.body;
    if (!body || !body.trim()) {
      this.refuse(t('No text to tokenize'));
      return null;
    }
    const label = msg('Failed to tokenize');
    if (!this._canWrite(label)) return null;
    const ignoredTokensConfig = getIgnoredTokensConfig(this.project);
    const untokenizedRanges = findUntokenizedRanges(
      body,
      primaryTokenLayer.tokens || [],
      info.sentenceTokenLayer?.tokens || [],
    );
    const newTokens = tokenizeText(body, ignoredTokensConfig, untokenizedRanges);
    const validation = validateTokenization(newTokens, body);
    if (!validation.isValid) {
      console.error(`Tokenization validation failed: ${validation.errors.join(', ')}`);
      this.refuse(t('Could not split the text into words.'));
      return null;
    }
    if (newTokens.length === 0) return 0;
    const words = newTokens.map((tok) => ({ id: pendingId(), begin: tok.begin, end: tok.end }));
    this._applyRawPatch((next, infoNext) => pushWords(infoNext, text.id, words));
    const send = async () => {
      const result = await this._client.tokens.bulkCreate(
        words.map((w) => ({
          id: w.id,
          tokenLayerId: primaryTokenLayer.id,
          text: text.id,
          begin: w.begin,
          end: w.end,
        })),
      );
      const newIds = createdIds(result);
      this._settle(new Map(words.map((w, i) => [w.id, newIds[i]])));
    };
    // A service run in the audit log, naming the rule. The words carry no
    // provenance: tokens are substrate, which the convention leaves unstamped.
    const ok = await this._queueWrite(
      label,
      send,
      undefined,
      builtinRun(BUILTIN_TOKENIZE_RULE_BASED),
    );
    return ok ? words.length : null;
  },

  // Delete all word tokens. The server cascades to morphemes (and their
  // spans + vocab links); the cascade is mirrored locally. A token the
  // ignored-tokens rule excludes (punctuation ud's Tokenize made, say) reads
  // as text here and stays, so Clear deletes the words it counts and the
  // document reads as it does where that punctuation has no token.
  async clearTokens() {
    const info = this.layerInfo;
    const cfg = readIgnoredTokens(info.primaryTokenLayer?.config);
    const slice = cpSlicer(this.body);
    const wordTokens = (info.primaryTokenLayer?.tokens || []).filter(
      (tok) => !isTokenIgnored(slice(tok.begin, tok.end), cfg),
    );
    if (wordTokens.length === 0) return true;
    const label = msg('Failed to clear tokens');
    if (!this._canWrite(label)) return false;
    const textId = info.primaryTextLayer?.text?.id;
    const wordIds = wordTokens.map((tok) => tok.id);
    const morphIds = (info.morphemeTokenLayer?.tokens || []).map((m) => m.id);
    this._applyRawPatch((next, infoNext, vocabs) =>
      removeTokensLocally(next, textId, [...wordIds, ...morphIds], vocabs),
    );
    return this._queueWrite(label, () => this._client.tokens.bulkDelete(wordIds.map(settledId)));
  },
};
