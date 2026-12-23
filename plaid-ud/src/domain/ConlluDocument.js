import {
  applyMetadataOps,
  cpLength,
  createdId,
  cpSlice,
  cpSlicer,
  isMachine,
  mergeMetadata,
  metadataOps,
  isReservedMetadataKey,
  applyTextOps,
  composeText,
  gapsToOps,
  readIgnoredTokens,
  wasReplayed,
  sameStoredValue,
  provenanceOf,
  survivingProvenance,
  survivorPatch,
} from '@larc-iu/plaid-client';
import { DocumentModel } from '../../../plaid-ui/src/domain/DocumentModel.js';
import { getUdLayerInfo, containsToken, dependencyRelationLayers } from '../utils/udLayerUtils.js';
import { readTokenizerLocale } from './udConfig.js';
import {
  SUPPRESS_KEY,
  extraEdges,
  isSuppressor,
  relabelRowsOver,
  suppressorFor,
  suppressorIdsOver,
} from './enhancedGraph.js';
import { notSetUp } from '../../../plaid-ui/src/domain/setupGuard.js';
import { pendingId, recordSettled, settledId } from '../../../plaid-ui/src/domain/pendingIds.js';
import {
  makeTextPlan,
  planOn,
  sendTextPlan,
  sendingPlan,
} from '../../../plaid-ui/src/lib/textSave.js';
import {
  deletesSentenceOrRow,
  editLogGaps,
  storedHolds,
} from '../../../plaid-ui/src/lib/editLog.js';
import { applyReshape } from '../../../plaid-ui/src/domain/textReshape.js';
import { isUnknownOutcome, isUnreachable } from '../../../plaid-ui/src/lib/errors.js';
import { joinSpansOn, singleSpanRule } from '../../../plaid-ui/src/domain/mergeRules.js';
import {
  applyTokenDelete,
  countDeleteLoss,
  countPartitionLoss,
  countSplitLoss,
  dropRelations,
  holdsPersonsWork,
} from '../../../plaid-ui/src/domain/annotationLoss.js';
import { otherDeleteLoss } from './otherLoss.js';
import { newUdWord, lemmaFromForm } from './newUdWord.js';
import { relationsCrossing } from '../utils/udReconcile.js';
import { makeValidators } from '../utils/udVocabMode.js';
import { importConlluDocument } from './conlluImport.js';
import {
  keptSentenceRows,
  sentenceRowMemo,
  byPosition,
  isVirtualWordId,
  sentenceHoldsWords,
  standInTokenId,
} from './sentenceRows.js';
import { interlinearMemo, keptInterlinear } from './interlinearRows.js';
import {
  readProjectVocabularies,
  vocabEntryTypes,
} from '../../../plaid-ui/src/domain/interlinear.js';
import { buildConllu, conlluLosses, formGivenFor } from './conlluSerialize.js';
import { gapTokenize, newlineSentenceRanges } from '../utils/basicTokenize.js';
import { normalizeFeature, featureRefusal, spaceRefusal } from '../utils/feats.js';
import { fieldName } from '../utils/fieldNames.js';
import { isProvKey } from '../utils/provenanceUi.js';
import { SENT_ID } from '../utils/udMetadata.js';
import { isEmptyMachineLemma } from './reviewTargets.js';
import { operationOf, shownLabel, writeLabel } from './writeLabel.js';
// By its real path: the `node --test` suite has no `@ui` alias.
import { msg, t } from '../../../plaid-ui/src/lib/i18n.js';

// The rows of an edit, each made under the id this page minted for it, as
// `_settle` takes them.
const madeAsMinted = (...rows) => new Map(rows.flat().map((r) => [r.id, r.id]));

// What a text save whose draft cannot be put onto the stored text is refused with.
const TEXT_CONFLICT = msg(
  'The same passage was changed elsewhere. Discard changes and redo the edit.',
);

// What a text save is refused with when the stored text's digest cannot be read.
const TEXT_UNREAD = msg('The saved text could not be read. Try again.');

// The body `gaps` make of `base`.
const gapsBody = (base, gaps) => applyTextOps(base, gapsToOps(gaps));

// A sentence's fields: its metadata lines but `sent_id`, `text` and
// provenance.
const sentenceFieldKeys = (sentence) =>
  Object.keys(sentence.metadata || {}).filter(
    (k) => k !== 'sent_id' && k !== 'text' && !isProvKey(k),
  );

// What a Text Editor save says when its text landed and the cut of its
// sentences after it did not.
const SENTENCES_NOT_CUT = msg('The text is saved. Its sentences were not split at line breaks.');

export class ConlluDocument extends DocumentModel {
  // `entryTypes` is the morph type each vocabulary entry goes by, for the
  // gloss line's joints (loadEntryTypes), null until read.
  constructor(options = {}) {
    super(options);
    this._entryTypes = options.entryTypes ?? null;
    this._entryTypesRead = null;
  }

  _own() {
    return { ...super._own(), entryTypes: this._entryTypes };
  }

  // Import a CoNLL-U text into a new document in the given project. The work
  // is `importConlluDocument`, which reads no loaded document at all: this is
  // the name every caller knows it by.
  static importFromConllu(
    client,
    projectId,
    name,
    conlluText,
    precomputedLayerInfo = null,
    options,
  ) {
    return importConlluDocument(client, projectId, name, conlluText, precomputedLayerInfo, options);
  }

  /**
   * The version the server holds of the document on screen, moved on by this
   * page's own writes. `version` counts the page's redraws.
   */
  get storedVersion() {
    return this._shownVersion;
  }

  // ----- layer info (cached per data version) -----
  get layerInfo() {
    return this._derived('layerInfo', () => getUdLayerInfo(this._raw));
  }

  get body() {
    return this.layerInfo.textLayer?.text?.body ?? '';
  }

  // ----- derived sentence/word/morpheme hierarchy (cached per version) -----
  get sentences() {
    return this._derived('sentences', () => this._buildSentences());
  }

  // The read-only gloss line of each sentence, by row id (interlinearRows.js):
  // another app's interlinear analysis of the same tokens, or null where a
  // sentence has none. Each sentence's value is the object it was while what
  // it read is the same, so a row an edit did not touch is not drawn again.
  get interlinear() {
    return this._derived('interlinear', () => {
      this._interlinearMemo ??= interlinearMemo();
      return keptInterlinear(
        this.body,
        this.layerInfo,
        this.sentences,
        this._interlinearMemo,
        this._entryTypes,
      );
    });
  }

  /** The morph type each vocabulary entry goes by, or null until read. */
  get entryTypes() {
    return this._entryTypes;
  }

  /**
   * Take the entries' morph types read elsewhere: a morpheme linked to an
   * entry stores no copy of its type, and the gloss line joins it by it.
   */
  setEntryTypes(entryTypes) {
    if (this._entryTypes === entryTypes) return;
    this._entryTypes = entryTypes;
    this._invalidate('interlinear');
    this._emit();
  }

  /**
   * Read the project's vocabularies, once per document, for the morph types
   * of the entries its gloss line's morphemes are linked to. Only when the
   * document has another app's morphemes. Reads, never writes. Resolves to
   * the types, or null.
   */
  loadEntryTypes() {
    if (!this._entryTypesRead) {
      this._entryTypesRead = this.layerInfo.igtMorphemeLayer
        ? readProjectVocabularies(this._client, this._project).then((read) => {
            const types = read ? vocabEntryTypes(read) : null;
            if (types) this.setEntryTypes(types);
            return types;
          })
        : Promise.resolve(null);
    }
    return this._entryTypesRead;
  }

  // The rows `buildSentenceRows` gives, which need nothing but the body and
  // the layer info, worked out again only where an edit changed what they
  // read (`keptSentenceRows`).
  _buildSentences() {
    this._rowMemo ??= sentenceRowMemo();
    return keptSentenceRows(this.body, this.layerInfo, this._rowMemo);
  }

  // ============================================================
  // Mutation infrastructure (the lifecycle itself is DocumentModel's)
  // ============================================================

  // A patch producer receives the clone of `_raw` and a freshly computed
  // layerInfo for that clone.
  _patchContext(next) {
    return [getUdLayerInfo(next)];
  }

  // ============================================================
  // Document-level operations
  // ============================================================

  // `rename` and `copyTo` are DocumentModel's: naming a document and copying
  // one are the same operation in every app, and the Details screen all three
  // mount calls them there.

  /** The document's own metadata, never null. */
  get metadata() {
    return this._raw?.metadata || {};
  }

  // Write one document metadata field. An empty value DELETES the key rather
  // than storing a blank. The CoNLL-U export writes no document fields at all
  // (only `# newdoc id`, from the document's name, and sentence fields), so a
  // document field is never in an exported file, set or cleared.
  //
  // A PATCH, not a replace: another app sharing this document may keep its own
  // keys here, and a full setMetadata would take them with it.
  //
  // The shared `plaid` namespace and the provenance keys are never a field: a
  // string there would take the document's settings (its text direction), or
  // the record of who made it, with it.
  async setDocumentMetadata(key, value) {
    if (isReservedMetadataKey(key)) return false;
    const next = value == null || value === '' ? null : String(value);
    if ((this.metadata[key] ?? null) === next) return false;
    const label = msg('Failed to save document metadata');
    if (!this._canWrite(label)) return false;
    this._applyRawPatch((raw) => {
      raw.metadata = mergeMetadata(raw.metadata, { [key]: next });
    });
    return this._queueWrite(
      label,
      () => this._client.documents.patchMetadata(this.id, metadataOps({ [key]: next })),
      `Set document ${key}`, // i18n-ignore: an audit label, sent to the server
    );
  }

  // Write one sentence metadata field, on the SENTENCE TOKEN, where CoNLL-U's
  // `# k = v` lines have always been read from and written back to (see
  // importFromConllu and toConllu). Same delete-on-empty rule as the document
  // level, and the same reason for a PATCH.
  async setSentenceMetadata(sentenceTokenId, key, value) {
    if (isReservedMetadataKey(key)) return false;
    const info = this.layerInfo;
    const token = (info.sentenceTokenLayer?.tokens || []).find(
      (tok) => tok.id === settledId(sentenceTokenId),
    );
    if (!token) return false;
    const next = value == null || value === '' ? null : String(value);
    if ((token.metadata?.[key] ?? null) === next) return false;
    // A sent_id names one sentence and holds no space, as UD's validator
    // requires, and as the exporter keeps the ids it makes.
    if (key === SENT_ID && next !== null) {
      if (/\s/u.test(next)) return this.refuse(t('A sent_id cannot contain spaces.'));
      const others = (info.sentenceTokenLayer?.tokens || []).filter((tok) => tok.id !== token.id);
      if (others.some((tok) => tok.metadata?.[SENT_ID] === next)) {
        return this.refuse(t('Another sentence has sent_id {id}.', { id: next }));
      }
    }
    const label = msg('Failed to save sentence metadata');
    if (!this._canWrite(label)) return false;
    this._applyRawPatch((raw, infoNext) => {
      for (const tok of infoNext.sentenceTokenLayer?.tokens || []) {
        if (tok.id === token.id) tok.metadata = mergeMetadata(tok.metadata, { [key]: next });
      }
    });
    return this._queueWrite(
      label,
      () => this._client.tokens.patchMetadata(settledId(token.id), metadataOps({ [key]: next })),
      `Set sentence ${key}`, // i18n-ignore: an audit label, sent to the server
    );
  }

  // ============================================================
  // Text-layer operations
  // ============================================================

  // A text save sends the edits made in the box, as the net change over the
  // body they were typed on (PATCH /texts/:id with `edits` and `base`, the
  // digest of that body). The server works out what they do to the tokens
  // over them (plaid.algos.text), which this cannot replay, and answers every
  // row it changed, which is put on screen in place of a refetch.
  //
  // `log` is the box's edit log (plaid-ui lib/editLog.js), or what
  // `sendEditLog` split off it: `{ base, digest, gaps }`. A string is a whole
  // new body, typed over the stored one (for scripts). `onStored(body,
  // digest)` hears the body that was stored. A save whose answer is lost is
  // sent again by the queue until it is answered, for as long as the page is
  // open, so it ends stored or refused.
  //
  // What goes is a plan: the gaps, the body they are over and its digest,
  // and a key seed of its own. It is kept outside the send, so a run of the
  // send after a lost answer (the queue's resend) sends the same request
  // under the same key, and a request that landed is answered from what it
  // stored. Our own sent gaps are never moved onto a text read after a lost
  // answer: that text may hold them already. A plan is made only before its
  // first send, and again after a 409 `text-changed`, which says the request
  // did not land: the gaps are moved onto the text read then (`rebaseEdits`)
  // under a new seed. Changes to the same passage, or a move that could be
  // read two ways, are refused and nothing is sent. No plan goes without a
  // digest.
  //
  // A plan sent again after a lost answer may be answered from its key with
  // the body its first send stored, and another user may have saved since.
  // The text is read then, and the document with it when the stored text
  // is not the one answered.
  async saveText(log, { onStored = null } = {}) {
    const label = msg('Failed to save text');
    if (!this._canWrite(label)) return false;
    const { textLayer } = this.layerInfo;
    const text = textLayer?.text;
    if (!text?.id && !textLayer?.id) return false;
    // The edits typed, never a whole new body: sent as one stretch typed
    // over, it would delete every word between two changes.
    if (typeof log === 'string') throw new Error('saveText takes the edits typed (an edit log).');
    const typedBase = log.base ?? '';
    const typedGaps = log.gaps ?? editLogGaps(log);
    // No keys until it is made ready to send (`_planText`).
    const plan = makeTextPlan({ base: typedBase, digest: log.digest ?? null, gaps: typedGaps });
    return this._queueWrite(
      label,
      () => this._sendText(text, textLayer, plan, label, onStored),
      undefined,
      { reload: !text?.id },
    );
  }

  // The send of saveText, run by the queue, and again by it after a lost
  // answer with `plan` as that run left it.
  async _sendText(text, textLayer, plan, label, onStored) {
    if (!text?.id) {
      // composed, as the server stores it
      const body = composeText(gapsBody(plan.base, plan.gaps)).text;
      await this._client.texts.create(textLayer.id, this.id, body);
      onStored?.(body, null);
      return;
    }
    // The sentences before the edit, read at the first send.
    plan.sentences ??= new Set((this.layerInfo.sentenceTokenLayer?.tokens || []).map((s) => s.id));
    // Whether the request last sent went under keys it was sent with before,
    // so its answer may be the first send's (a lost answer goes to the queue,
    // which runs this again with the plan as it is).
    let again = false;
    // Whether someone else wrote in the document since the page read it.
    let behind = false;
    const result = await sendTextPlan({
      prepare: async () => plan.keys != null || this._planText(text.id, plan),
      send: async () => {
        again = sendingPlan(plan);
        const sent = await this._sendUnchecked(() =>
          this._client.withOperation(
            label,
            () =>
              this._client.texts.edit(text.id, gapsToOps(plan.gaps), undefined, {
                base: plan.digest,
              }),
            { keys: plan.keys },
          ),
        );
        behind = sent.behind;
        return sent.answer;
      },
      sentBefore: () => again,
      readStored: async () => {
        await this._reloadInSend();
        return this._storedText(text.id);
      },
      holds: (now) => storedHolds(plan.base, plan.gaps, now.body),
      replan: async (stored) => {
        if (!stored) await this._reloadInSend();
        plan.keys = null;
      },
      conflict: t(TEXT_CONFLICT),
    });
    if ('stored' in result || result.nothing) {
      const now = 'stored' in result ? result.stored : this._storedText(text.id);
      await this._cutMadeSentence(text.id, plan.sentences);
      onStored?.(now.body, now.digest);
      return;
    }
    const { answer } = result;
    if (typeof answer?.body === 'string') {
      this._applyRawPatch((raw) => {
        Object.assign(raw, applyReshape(raw, text.id, answer));
      });
      // Maybe answered from its key, with the body its first send stored:
      // sent again here, or by the client inside its own resend. The save
      // has landed either way, so a read that fails leaves the answer on
      // screen.
      if (behind) {
        await this._reloadLanded();
      } else if (again || wasReplayed(answer)) {
        try {
          const stored = await this._client.texts.get(text.id);
          if (stored?.digest !== answer.digest) await this._reloadInSend();
        } catch (err) {
          console.error('Reading the text after a resent save failed:', err);
        }
      }
    } else {
      await this._reloadLanded();
    }
    await this._cutMadeSentence(text.id, plan.sentences);
    const now = this._storedText(text.id);
    onStored?.(now.body, now.digest);
  }

  // An edit that took every sentence with it leaves the one sentence the
  // server made over the whole text. It is cut as Tokenize cuts a text with
  // no sentence, one per run of lines (newlineSentenceRanges), in one batch.
  // Each cut keeps the sentence on its left. `before` is the sentences'
  // ids before the edit.
  async _cutMadeSentence(textId, before) {
    const sentences = this.layerInfo.sentenceTokenLayer?.tokens || [];
    if (!before?.size || sentences.length !== 1 || before.has(sentences[0].id)) return;
    const cuts = newlineSentenceRanges(this._storedText(textId).body)
      .slice(1)
      .map(([begin]) => begin)
      .reverse();
    if (!cuts.length) return;
    const id = sentences[0].id;
    // The text is stored whatever becomes of the cut, so a refused one is
    // said as what was not done, not as a failed save. One the network lost
    // goes to the queue, which runs the save again: its edit is answered from
    // what it stored, and the sentences stored are looked at again.
    try {
      await this._client.batched(async (b) => {
        for (const at of cuts) b.tokens.split(id, at);
      });
    } catch (err) {
      if (isUnreachable(err) || isUnknownOutcome(err)) throw err;
      console.error(SENTENCES_NOT_CUT, err);
      this.refuse(t(SENTENCES_NOT_CUT));
    }
    try {
      await this._reloadInSend();
    } catch (err) {
      console.error('Reading the document after the save failed:', err);
    }
  }

  // Makes `plan` (see saveText) ready to send on the text as last read, by
  // plaid-ui's planOn, the rule igt's Baseline plans by too: its gaps moved
  // onto that body when it has moved on, its digest (with none known the
  // text is read once more, then the save is refused), and a new key seed.
  // False when it changes nothing. Throws when the gaps cannot be moved.
  _planText(textId, plan) {
    return planOn(plan, this._storedText(textId), {
      read: async () => {
        await this._reloadInSend();
        return this._storedText(textId);
      },
      keySeed: () => this._client.keySeed?.(),
      conflict: t(TEXT_CONFLICT),
      unread: t(TEXT_UNREAD),
    });
  }

  // The body and digest of text `textId` as last read or answered.
  _storedText(textId) {
    const text = this.layerInfo.textLayer?.text;
    return text?.id === textId
      ? { body: text.body ?? '', digest: text.digest ?? null }
      : { body: '', digest: null };
  }

  // ============================================================
  // Token operations
  // ============================================================

  // Tokenize the document body into the full sentence > word > morpheme
  // hierarchy, with a default lemma span on each morpheme.
  async tokenize(textContent) {
    const info = this.layerInfo;
    const text = info.textLayer?.text;
    const { sentenceTokenLayer, wordTokenLayer, morphemeTokenLayer, lemmaLayer } = info;
    const sentenceTokens = sentenceTokenLayer?.tokens || [];
    const wordTokens = wordTokenLayer?.tokens || [];

    if (!textContent.trim()) {
      this.refuse(t('No text to tokenize.'));
      return false;
    }
    if (!text?.id) {
      this.refuse(t('The text is not saved.'));
      return false;
    }
    if (!sentenceTokenLayer?.id || !wordTokenLayer?.id || !morphemeTokenLayer?.id) {
      this.refuse(notSetUp('UD token layers missing'));
      return false;
    }
    const label = msg('Failed to create tokens');
    if (!this._canWrite(label)) return false;

    const body = textContent;

    // Sentences: the ones there are, else a gap-free partition of [0, len),
    // broken at runs of newlines. Tokenize only adds: a tokenized text keeps
    // its sentences and tokens, and only what no token covers is tokenized,
    // as in IGT (ruling 28, 2026-10-16).
    const keepSentences = sentenceTokens.length > 0;
    const sentenceRanges = keepSentences
      ? [...sentenceTokens].sort((a, b) => a.begin - b.begin).map((s) => [s.begin, s.end])
      : newlineSentenceRanges(body);

    // Words: Unicode-aware basic tokenization. Punctuation flanked by
    // letters/digits on both sides stays in the word (contractions,
    // hyphenated forms, abbreviations, decimal numbers); edge or standalone
    // punctuation becomes its own one-character token, in the segmenter's
    // locale (readTokenizerLocale).
    const tokenizerLocale = readTokenizerLocale(info.textLayer, this._project);
    const wordRanges = gapTokenize(
      body,
      sentenceRanges,
      wordTokens,
      tokenizerLocale,
      readIgnoredTokens(wordTokenLayer.config),
    );
    if (keepSentences && wordRanges.length === 0) {
      this.refuse(t('No untokenized text.'));
      return false;
    }

    const sentences = keepSentences
      ? []
      : sentenceRanges.map(([begin, end]) => ({ id: pendingId(), begin, end }));
    const words = wordRanges.map(([begin, end]) => ({ id: pendingId(), begin, end }));
    // One code-point spread of the body for every word, not one per word.
    const sliceBody = cpSlicer(body);
    const made = wordRanges.map(([begin, end]) =>
      newUdWord({ begin, end }, { text: sliceBody(begin, end) }, lemmaLayer),
    );
    const morphemes = made.map((m) => m.word);
    const lemmas = made.flatMap((m) => (m.lemma ? [m.lemma] : []));
    const byBegin = (a, b) => a.begin - b.begin;
    this._applyRawPatch((next, infoNext) => {
      if (!keepSentences) {
        // Relations another layer keeps inside one sentence that the new
        // sentences cut go in the same transaction (REV-N5-APPS R3).
        const layers = infoNext.textLayer?.tokenLayers || [];
        dropRelations(
          layers,
          countPartitionLoss(layers, infoNext.sentenceTokenLayer.id, sentenceRanges).relationIds,
        );
        infoNext.sentenceTokenLayer.tokens = sentences.map((tok) => ({ ...tok }));
      }
      infoNext.wordTokenLayer.tokens = [
        ...(infoNext.wordTokenLayer.tokens || []),
        ...words.map((tok) => ({ ...tok })),
      ].sort(byBegin);
      infoNext.morphemeTokenLayer.tokens = [
        ...(infoNext.morphemeTokenLayer.tokens || []),
        ...morphemes.map((tok) => ({ ...tok })),
      ].sort(byBegin);
      if (lemmas.length && infoNext.lemmaLayer) {
        infoNext.lemmaLayer.spans = [
          ...(infoNext.lemmaLayer.spans || []),
          ...lemmas.map((span) => ({ ...span, tokens: [...span.tokens] })),
        ];
      }
    });

    // Every row is made under the id this page minted, so the default lemma
    // spans name their morphemes without waiting for an answer. They go in a
    // request of their own after the tokens: one request for both would have
    // to fit the server's cap on a request's body. A refusal of the second
    // refetches the document, which shows the words without their lemmas.
    return this._queueWrite(label, async () => {
      const bulk = (layer, rows) =>
        rows.map(({ id, begin, end }) => ({
          id,
          tokenLayerId: layer.id,
          text: text.id,
          begin,
          end,
        }));
      await this._client.batched(async (b) => {
        if (sentences.length > 0) b.tokens.bulkCreate(bulk(sentenceTokenLayer, sentences));
        if (words.length > 0) {
          b.tokens.bulkCreate(bulk(wordTokenLayer, words));
          b.tokens.bulkCreate(bulk(morphemeTokenLayer, morphemes));
        }
      });
      await this._client.batched(async (b) => {
        if (lemmas.length) {
          b.spans.bulkCreate(
            lemmas.map((span) => ({
              id: span.id,
              spanLayerId: lemmaLayer.id,
              tokens: span.tokens,
              value: span.value,
              metadata: span.metadata,
            })),
          );
        }
      });
      this._settle(madeAsMinted(sentences, words, morphemes, lemmas));
    });
  }

  // The tokens Clear tokens deletes: the sentences, or the words when there
  // are none, or the syntactic words when there are neither. Everything under
  // them goes with them.
  _clearRoots() {
    const { sentenceTokenLayer, wordTokenLayer, morphemeTokenLayer } = this.layerInfo;
    const chain = [sentenceTokenLayer, wordTokenLayer, morphemeTokenLayer];
    const rootIndex = chain.findIndex((layer) => layer?.tokens?.length > 0);
    return rootIndex === -1 ? null : { chain, rootIndex, roots: chain[rootIndex].tokens };
  }

  // What Clear tokens deletes, on every layer of the text, whoever made it:
  // `{ sentences, tokens, words, annotations, links }`. A token's own content
  // (a sentence's metadata, say) counts as an annotation.
  clearLoss() {
    const info = this.layerInfo;
    const found = this._clearRoots();
    const loss = countDeleteLoss(
      info.textLayer?.tokenLayers || [],
      (found?.roots || []).map((tok) => tok.id),
      { content: true },
    );
    const of = (layer) => (layer ? loss.byLayer.get(layer.id) || 0 : 0);
    return {
      sentences: of(info.sentenceTokenLayer),
      tokens: of(info.wordTokenLayer),
      words: of(info.morphemeTokenLayer),
      annotations: loss.annotations,
      links: loss.links,
    };
  }

  // The layers this editor reads, and so counts itself: the syntactic words
  // and every span and relation layer on them.
  _ownLossLayers() {
    const { morphemeTokenLayer } = this.layerInfo;
    return morphemeTokenLayer ? [morphemeTokenLayer.id] : [];
  }

  // What deleting a token takes on the text's other layers, beyond what
  // `annotationLossForWord` counts: `{ annotations, links, shortened }`
  // (domain/otherLoss.js).
  otherLossForWord(word) {
    return otherDeleteLoss(this.layerInfo, [word.id]);
  }

  // The join a click at `charPos` makes, or null when no sentence starts
  // there or none comes before: `{ prevSent, between, startsHere }`. A
  // sentence with no words between has no row (`sentenceHoldsWords`), so the
  // sentence before on screen is the nearest one with words, and the
  // word-less ones between join it too.
  _sentenceJoin(at) {
    const charPos = this._boundaryAt(at);
    const sentenceTokens = this.layerInfo.sentenceTokenLayer?.tokens || [];
    const startsHere = sentenceTokens.find((s) => s.begin === charPos);
    if (!startsHere) return null;
    let prevSent = sentenceTokens.find((s) => s.end === charPos);
    if (!prevSent) return null;
    const sorted = (layer) => [...(layer?.tokens || [])].sort((a, b) => a.begin - b.begin);
    const words = sorted(this.layerInfo.wordTokenLayer);
    const morphemes = sorted(this.layerInfo.morphemeTokenLayer);
    const between = [];
    for (;;) {
      if (sentenceHoldsWords(prevSent, words, morphemes)) break;
      const earlier = sentenceTokens.find((s) => s.end === prevSent.begin && s !== prevSent);
      if (!earlier) break;
      between.unshift(prevSent);
      prevSent = earlier;
    }
    if (!sentenceHoldsWords(prevSent, words, morphemes)) {
      // Nothing before holds words: join the sentence right before, as ever.
      prevSent = between.pop() ?? prevSent;
      between.length = 0;
    }
    return { prevSent, between, startsHere };
  }

  // Where a click at `charPos` (a token's begin) puts a sentence boundary:
  // the start of its sentence when no token of the sentence begins before
  // it. A sentence can begin on text no token covers (a line's leading
  // spaces, a deleted `«`), and its first token is its first all the same:
  // a click there joins, and never splits off a sentence of no words.
  _boundaryAt(charPos) {
    const sentences = this.layerInfo.sentenceTokenLayer?.tokens || [];
    const s = sentences.find((tok) => tok.begin < charPos && charPos < tok.end);
    if (!s) return charPos;
    const words = this.layerInfo.wordTokenLayer?.tokens || [];
    return words.some((w) => w.begin >= s.begin && w.begin < charPos) ? charPos : s.begin;
  }

  // The sentence fields a join at `charPos` deletes: the field names of
  // every sentence that joins the one before, in order, one per field (R54).
  // The sentence before keeps its own.
  sentenceFieldsLostByJoin(charPos) {
    const join = this._sentenceJoin(charPos);
    if (!join) return [];
    return [...join.between, join.startsHere].flatMap(sentenceFieldKeys);
  }

  // What splitting the sentence at `charPos` takes on the text's other layers:
  // the relations a layer keeps inside one sentence that would cross the new
  // boundary. This editor's own dependencies go without a question.
  otherLossForSentenceSplit(at) {
    const charPos = this._boundaryAt(at);
    const sentences = this.layerInfo.sentenceTokenLayer?.tokens || [];
    const containing = sentences.find((s) => s.begin < charPos && charPos < s.end);
    if (!containing) return { annotations: 0, links: 0 };
    const loss = countSplitLoss(
      this.layerInfo.textLayer?.tokenLayers || [],
      containing.id,
      charPos,
      { skip: this._ownLossLayers() },
    );
    return { annotations: loss.annotations, links: loss.links };
  }

  // What Tokenize takes on the text's other layers: the relations a layer
  // keeps inside one sentence whose ends the new sentences put in two. The
  // built-in breaks `body` at newlines, so its count is exact. A service
  // decides its own breaks, so for one (`body` null) it is the most they can
  // take. `{ annotations, links }`.
  // How many tokens Tokenize would add to `body` (its saved text): every
  // token for an untokenized text, else one for each stretch no token covers.
  tokenizeGaps(body) {
    // Read on every render of the Text Editor (its "No untokenized text."
    // hint): worked out once per data version and body.
    const key = body || '';
    const memo = this._derived('tokenizeGaps', () => new Map());
    if (!memo.has(key)) {
      memo.clear();
      memo.set(key, this._countGaps(key));
    }
    return memo.get(key);
  }

  _countGaps(body) {
    const { sentenceTokenLayer, wordTokenLayer, textLayer } = this.layerInfo;
    const sentences = sentenceTokenLayer?.tokens || [];
    const ranges = sentences.length
      ? [...sentences].sort((a, b) => a.begin - b.begin).map((s) => [s.begin, s.end])
      : newlineSentenceRanges(body || '');
    const locale = readTokenizerLocale(textLayer, this._project);
    return gapTokenize(
      body || '',
      ranges,
      wordTokenLayer?.tokens || [],
      locale,
      readIgnoredTokens(wordTokenLayer?.config),
    ).length;
  }

  tokenizeLoss(body) {
    const { textLayer, sentenceTokenLayer } = this.layerInfo;
    // A text with sentences keeps them: Tokenize only adds tokens.
    if (!sentenceTokenLayer || (body != null && sentenceTokenLayer.tokens?.length)) {
      return { annotations: 0, links: 0 };
    }
    const loss = countPartitionLoss(
      textLayer?.tokenLayers || [],
      sentenceTokenLayer.id,
      body == null ? 'any' : newlineSentenceRanges(body),
      { skip: this._ownLossLayers() },
    );
    return { annotations: loss.annotations, links: loss.links };
  }

  // What a tokenizer service's run takes, on every layer, this editor's
  // own included. A service makes the sentences when the text has none, and
  // resets them when one sentence covers the text: that deletes the
  // sentence, every token under it and everything on them. Either way its
  // breaks cut the relations a layer keeps inside one sentence. It decides
  // its own breaks, so the cut is the most they can take. With more
  // sentences it only fills in words and takes nothing. A token counts when
  // it holds content of its own, or when a person made or verified it, as
  // the service counts it. `{ annotations, links }`.
  serviceTokenizeLoss() {
    const { textLayer, sentenceTokenLayer } = this.layerInfo;
    const sentences = sentenceTokenLayer?.tokens || [];
    if (!sentenceTokenLayer || sentences.length > 1) return { annotations: 0, links: 0 };
    const layers = textLayer?.tokenLayers || [];
    const ids = sentences.map((tok) => tok.id);
    const reset = countDeleteLoss(layers, ids, { content: holdsPersonsWork });
    const cut = countPartitionLoss(layers, sentenceTokenLayer.id, 'any', { deleting: ids });
    return { annotations: reset.annotations + cut.annotations, links: reset.links };
  }

  // What Parse takes the same way, when it makes the sentences: a parser
  // keeps the sentences and words a document has, and tokenizes from scratch
  // only when it lacks either. Its breaks are its own, so this is the most
  // they can take. `{ annotations, links }`.
  parseLoss() {
    const { sentenceTokenLayer, wordTokenLayer } = this.layerInfo;
    if (sentenceTokenLayer?.tokens?.length && wordTokenLayer?.tokens?.length) {
      return { annotations: 0, links: 0 };
    }
    return this.tokenizeLoss(null);
  }

  // Clear all tokens by deleting the sentence (root) tokens, which cascades
  // to words, morphemes, spans and relations server-side, another app's
  // layers nested under them included. Locally the whole cascade goes at once.
  async clearTokens() {
    const label = msg('Failed to clear tokens');
    if (!this._canWrite(label)) return false;
    const found = this._clearRoots();
    if (!found) return false;
    const roots = found.roots.map((tok) => tok.id);
    this._applyRawPatch((next, infoNext) =>
      applyTokenDelete(infoNext.textLayer?.tokenLayers || [], roots),
    );
    return this._queueWrite(label, () => this._client.tokens.bulkDelete(roots.map(settledId)));
  }

  // Toggle a sentence boundary at a character position (a word's begin
  // offset). The sentence layer is partitioning, so this is a split (add)
  // or merge (remove).
  async toggleSentenceBoundary(at) {
    const charPos = this._boundaryAt(at);
    const label = msg('Failed to update sentence boundary');
    const { sentenceTokenLayer } = this.layerInfo;
    const sentenceTokens = sentenceTokenLayer?.tokens || [];

    const join = this._sentenceJoin(charPos);
    if (join) {
      // Remove the boundary: merge with the preceding sentence. Merging
      // only widens a sentence, so no dependency relation can become invalid.
      const { prevSent, between, startsHere } = join;
      if (!this._canWrite(label)) return false;
      const joined = new Set([...between, startsHere].map((tok) => tok.id));
      const beganAt = new Map([...between, startsHere].map((tok) => [tok.id, tok.begin]));
      // A sentence a person merges carries no mark unless one of the merged
      // carried one (the writer's policy, reshapeStamp).
      const patch = survivorPatch(
        prevSent.metadata,
        survivingProvenance([prevSent, ...between, startsHere].map((tok) => tok.metadata)),
        this.writer.reshapeStamp,
      );
      const joinStamp = this.writer.isContributor ? this.writer.confirmFragment() : null;
      const joinedIds = new Set();
      this._applyRawPatch((next, info) => {
        const layer = info.sentenceTokenLayer;
        if (layer?.tokens) {
          const p = layer.tokens.find((tok) => tok.id === prevSent.id);
          if (p) p.end = startsHere.end;
          if (p && patch) p.metadata = mergeMetadata(p.metadata, patch);
          layer.tokens = layer.tokens.filter((tok) => !joined.has(tok.id));
        }
        // The merge moves the joined sentences' spans (another app's
        // sentence fields) onto the survivor, and a field's one-span rule
        // joins them there in the merge's transaction (HUNT-model M5).
        for (const sl of layer?.spanLayers || []) {
          const own = new Set();
          const beginOf = new Map();
          for (const sp of sl.spans || []) {
            if (!Array.isArray(sp.tokens)) continue;
            if (sp.tokens.length === 1 && sp.tokens[0] === prevSent.id) own.add(sp.id);
            const moved = sp.tokens.find((id) => joined.has(id));
            if (moved === undefined) continue;
            if (sp.tokens.length === 1) beginOf.set(sp.id, beganAt.get(moved));
            sp.tokens = [...new Set(sp.tokens.map((id) => (joined.has(id) ? prevSent.id : id)))];
          }
          const rule = singleSpanRule(sl);
          const kept =
            rule && joinSpansOn(sl, prevSent.id, beginOf, own, rule['join-with'] ?? ' | ');
          // A contributor's merge is their edit of a field it joins two
          // values into, after the server's join gave it the mark of the
          // value that most needs review. A verifier's writes nothing.
          if (kept && joinStamp) {
            kept.metadata = mergeMetadata(kept.metadata || {}, joinStamp);
            joinedIds.add(kept.id);
          }
        }
      });
      if (between.length === 0 && !patch && !joinedIds.size) {
        return this._queueWrite(label, () =>
          this._client.tokens.merge(settledId(prevSent.id), settledId(startsHere.id)),
        );
      }
      return this._queueWrite(label, () =>
        this._client.batched(async (b) => {
          for (const tok of [...between, startsHere]) {
            b.tokens.merge(settledId(prevSent.id), settledId(tok.id));
          }
          if (patch) b.tokens.patchMetadata(settledId(prevSent.id), metadataOps(patch));
          for (const id of joinedIds) b.spans.patchMetadata(settledId(id), metadataOps(joinStamp));
        }),
      );
    }

    const containing = sentenceTokens.find((s) => s.begin < charPos && charPos < s.end);
    if (!containing) return false;
    if (!this._canWrite(label)) return false;

    // A dependency relation whose endpoints land on opposite sides of charPos
    // would cross the new sentence boundary (UD relations are
    // sentence-internal). The server's same-ancestor rule deletes them in the
    // split's own transaction, read from what is stored, so one drawn since
    // this copy was read goes too. Here they only leave the screen.
    const crossing = relationsCrossing(this.layerInfo, charPos);
    const removedRelIds = new Set(crossing);
    // The split keeps the left half's identity; the right half is new. The
    // server copies the sentence's provenance onto it (preserveOnSplit), and
    // both halves then take the writer's reshapeStamp: nothing for an
    // unmarked sentence.
    const rightId = pendingId();
    const halfPatch = survivorPatch(containing.metadata, {}, this.writer.reshapeStamp);

    this._applyRawPatch((next, info) => {
      // The other layers' relations the server's rule deletes in the split's
      // transaction leave this copy with it, so a later count does not find
      // them (REV-N5-APPS R3).
      const layers = info.textLayer?.tokenLayers || [];
      dropRelations(layers, countSplitLoss(layers, containing.id, charPos).relationIds);
      if (info.sentenceTokenLayer?.tokens) {
        const s = info.sentenceTokenLayer.tokens.find((tok) => tok.id === containing.id);
        if (s) s.end = charPos;
        if (s && halfPatch) s.metadata = mergeMetadata(s.metadata, halfPatch);
        const rightMd = mergeMetadata(provenanceOf(containing.metadata), halfPatch);
        info.sentenceTokenLayer.tokens.push({
          id: rightId,
          begin: charPos,
          end: containing.end,
          ...(Object.keys(rightMd).length ? { metadata: rightMd } : {}),
        });
      }
      if (removedRelIds.size) {
        for (const layer of dependencyRelationLayers(info)) {
          if (!Array.isArray(layer.relations)) continue;
          layer.relations = layer.relations.filter((r) => !removedRelIds.has(r.id));
        }
      }
    });

    return this._queueWrite(label, async () => {
      if (!halfPatch) {
        const res = await this._client.tokens.split(settledId(containing.id), charPos, undefined, {
          id: rightId,
        });
        this._settle(new Map([[rightId, createdId(res)]]));
        return;
      }
      const results = await this._client.batched(async (b) => {
        b.tokens.split(settledId(containing.id), charPos, undefined, { id: rightId });
        b.tokens.patchMetadata(settledId(containing.id), metadataOps(halfPatch));
        b.tokens.patchMetadata(rightId, metadataOps(halfPatch));
      });
      this._settle(new Map([[rightId, createdId(results?.[0])]]));
    });
  }

  // Set a word's morphemes from a list of forms. One form = an ordinary
  // word; multiple forms = a multiword token. Every morpheme spans the
  // FULL word extent (overlap allowed); a Form span carries each morpheme's
  // surface form.
  //
  // As many forms as the token has words respells them: each word keeps its
  // token and everything on it, and only its Form is written
  // (`_respellWords`). A different count replaces them: the old morphemes go
  // with everything on them, as the server's cascade takes them, and the new
  // ones show under pending ids. `annotationLossForWord` says what goes.
  //
  // Two-batch atomicity: (1) delete-old + create-new morphemes in one
  // atomic batch. (2) Form + Lemma spans for the new morphemes in a second
  // atomic batch (batch ops cannot reference ids created earlier in the
  // same batch).
  async setWordMorphemes(word, forms) {
    const cleanForms = forms.map((f) => (f || '').trim()).filter((f) => f.length > 0);
    if (cleanForms.length === 0) return false;
    const label = msg('Failed to set words');
    const { textLayer, morphemeTokenLayer, lemmaLayer, formLayer } = this.layerInfo;
    const text = textLayer?.text;
    if (!morphemeTokenLayer?.id || !text?.id) {
      this.refuse(notSetUp('UD word layer missing'));
      return false;
    }
    if (!this._canWrite(label)) return false;
    const morphemeTokens = morphemeTokenLayer.tokens || [];

    // Use the persisted body for the form-vs-substring comparison and for
    // the word's surface form. Morpheme begin/end are in body coordinates,
    // so substring(body, word.begin, word.end) is the authoritative surface.
    const body = this.body;
    const wordSubstring = cpSlice(body, word.begin, word.end);
    const isMwt = cleanForms.length > 1;
    const existingMeta = word.metadata || {};
    // Decide whether the word's `form` needs to change. Only that key and
    // `formText`, the text an imported form was given for, are written, so the
    // word's other metadata is never sent from this copy. A form given for the
    // text as it is now stays: how the token divides into words says nothing
    // of it. Any other goes with its `formText`, which would vouch for the new
    // form once an edit put that text back.
    const formOps = [];
    if (isMwt) {
      if (existingMeta.form !== wordSubstring && !formGivenFor(existingMeta, wordSubstring)) {
        formOps.push({ op: 'set', path: ['form'], value: wordSubstring });
      }
    } else if (existingMeta.form != null) {
      formOps.push({ op: 'delete', path: ['form'] });
    }
    if (formOps.length && existingMeta.formText != null) {
      formOps.push({ op: 'delete', path: ['formText'] });
    }
    const wordFormOps = formOps.length ? formOps : null;

    const existing = morphemeTokens.filter((m) => containsToken(word, m));
    if (existing.length === cleanForms.length) {
      const ordered = [...existing].sort(byPosition);
      return this._respellWords(word, ordered, cleanForms, wordSubstring, wordFormOps, label);
    }
    const removedMorphIds = existing.map((m) => m.id);
    const made = cleanForms.map((form, i) =>
      newUdWord(
        { begin: word.begin, end: word.end, precedence: i },
        { form, text: wordSubstring },
        lemmaLayer,
      ),
    );
    const morphemes = made.map((m) => m.word);
    const lemmaSpans = made.flatMap((m) => (m.lemma ? [m.lemma] : []));
    // A Form typed here is a value the writer made: it carries their create
    // stamp, as a Form added to a word in place does (_respellWords).
    const formStamp = this.writer.createStamp;
    const formSpans = [];
    morphemes.forEach((m, i) => {
      const form = cleanForms[i];
      if (formLayer?.id && (isMwt || form !== wordSubstring)) {
        formSpans.push({
          id: pendingId(),
          tokens: [m.id],
          value: form,
          ...(formStamp ? { metadata: formStamp } : {}),
        });
      }
    });

    this._applyRawPatch((next, info) => {
      if (wordFormOps) {
        const w = (info.wordTokenLayer?.tokens || []).find((tok) => tok.id === settledId(word.id));
        if (w) w.metadata = applyMetadataOps(w.metadata, wordFormOps);
      }
      applyTokenDelete(info.textLayer?.tokenLayers || [], removedMorphIds);
      const layer = info.morphemeTokenLayer;
      layer.tokens = (layer.tokens || []).concat(morphemes.map((m) => ({ ...m })));
      const add = (spanLayer, spans) => {
        if (!spanLayer || spans.length === 0) return;
        if (!Array.isArray(spanLayer.spans)) spanLayer.spans = [];
        spanLayer.spans.push(...spans.map((s) => ({ ...s, tokens: [...s.tokens] })));
      };
      add(info.formLayer, formSpans);
      add(info.lemmaLayer, lemmaSpans);
    });

    // One batch: the morpheme replacement, the word's metadata and the new
    // words' Form and Lemma spans commit or roll back together, so no word is
    // left without its Lemma span (which its relations hang on). The spans
    // name the morphemes by the ids this page minted.
    return this._queueWrite(label, async () => {
      const ops = (spanLayer, spans) =>
        spans.map((s) => ({
          id: s.id,
          spanLayerId: spanLayer.id,
          tokens: s.tokens,
          value: s.value,
          ...(s.metadata ? { metadata: s.metadata } : {}),
        }));
      await this._client.batched(async (b) => {
        if (existing.length) b.tokens.bulkDelete(existing.map((m) => settledId(m.id)));
        b.tokens.bulkCreate(
          morphemes.map(({ id, begin, end, precedence }) => ({
            id,
            tokenLayerId: morphemeTokenLayer.id,
            text: text.id,
            begin,
            end,
            precedence,
          })),
        );
        if (wordFormOps) b.tokens.patchMetadata(settledId(word.id), wordFormOps);
        if (formSpans.length) b.spans.bulkCreate(ops(formLayer, formSpans));
        if (lemmaSpans.length) b.spans.bulkCreate(ops(lemmaLayer, lemmaSpans));
      });
      this._settle(madeAsMinted(morphemes, formSpans, lemmaSpans));
    });
  }

  // The Form writes that respell a token's words in place, as many forms as
  // it has words, in order of precedence. A word whose form is the token's
  // own text carries no Form span (see setWordMorphemes). Nothing else on the
  // words is touched.
  _respellWords(word, morphemes, forms, wordSubstring, wordFormOps, label) {
    const { formLayer } = this.layerInfo;
    const isMwt = forms.length > 1;
    const plan = [];
    morphemes.forEach((m, i) => {
      const want = isMwt || forms[i] !== wordSubstring ? forms[i] : null;
      const span = (formLayer?.spans || []).find(
        (s) => Array.isArray(s.tokens) && s.tokens.includes(m.id),
      );
      if (span && want == null) plan.push({ kind: 'delete', span });
      else if (span && !sameStoredValue(span.value, want)) {
        plan.push({
          kind: 'update',
          span,
          value: want,
          stamp: this.writer.valueEditStamp(span.metadata, { value: want }),
        });
      } else if (!span && want != null && formLayer?.id) {
        const stamp = this.writer.createStamp;
        plan.push({ kind: 'create', morpheme: m, id: pendingId(), value: want, stamp });
      }
    });
    if (plan.length === 0 && !wordFormOps) return true;

    this._applyRawPatch((next, info) => {
      if (wordFormOps) {
        const w = (info.wordTokenLayer?.tokens || []).find((tok) => tok.id === settledId(word.id));
        if (w) w.metadata = applyMetadataOps(w.metadata, wordFormOps);
      }
      const layer = info.formLayer;
      if (!layer) return;
      if (!Array.isArray(layer.spans)) layer.spans = [];
      for (const step of plan) {
        if (step.kind === 'delete') {
          layer.spans = layer.spans.filter((s) => s.id !== step.span.id);
        } else if (step.kind === 'update') {
          const s = layer.spans.find((x) => x.id === step.span.id);
          if (!s) continue;
          s.value = step.value;
          if (step.stamp) s.metadata = mergeMetadata(s.metadata, step.stamp);
        } else {
          layer.spans.push({
            id: step.id,
            tokens: [step.morpheme.id],
            value: step.value,
            ...(step.stamp ? { metadata: step.stamp } : {}),
          });
        }
      }
    });

    return this._queueWrite(label, async () => {
      const creates = [];
      let at = 0;
      const results = await this._client.batched(async (b) => {
        if (wordFormOps) {
          b.tokens.patchMetadata(settledId(word.id), wordFormOps);
          at += 1;
        }
        for (const step of plan) {
          if (step.kind === 'delete') {
            b.spans.delete(settledId(step.span.id));
            at += 1;
          } else if (step.kind === 'update') {
            const id = settledId(step.span.id);
            b.spans.update(id, step.value);
            at += 1;
            if (step.stamp) {
              b.spans.patchMetadata(id, metadataOps(step.stamp));
              at += 1;
            }
          } else {
            creates.push([step.id, at]);
            b.spans.create(
              formLayer.id,
              [settledId(step.morpheme.id)],
              step.value,
              step.stamp || undefined,
              undefined,
              { id: step.id },
            );
            at += 1;
          }
        }
      });
      this._settle(new Map(creates.map(([id, i]) => [id, createdId(results[i])])));
    });
  }

  // What replacing a token's words deletes with them, as the Text Editor
  // asks before it does: the annotations on the words (a lemma that only
  // repeats the word's form is not counted) and the dependency relations
  // attached to them. `forms` counts the words' Form spans: every one on a
  // token of several words, and one that differs from the text on a token of
  // one word. Deleting the token loses them, while retyping its words writes
  // the new forms. `{ annotations, relations, forms }`.
  annotationLossForWord(word) {
    const { annotations, relations, forms } = this._wordLoss(word);
    return { annotations, relations: relations.size, forms };
  }

  // annotationLossForWord's count, with the token's words and the relations
  // as a set of ids, so a count over several tokens takes each one once.
  _wordLoss(word) {
    const info = this.layerInfo;
    const morphemes = (info.morphemeTokenLayer?.tokens || []).filter((m) => containsToken(word, m));
    const ids = new Set(morphemes.map((m) => m.id));
    const on = (layer) =>
      (layer?.spans || []).filter(
        (s) => Array.isArray(s.tokens) && s.tokens.some((tok) => ids.has(tok)),
      );
    const formSpans = on(info.formLayer);
    const forms = new Map(formSpans.map((s) => [s.tokens[0], s.value]));
    const surface = cpSlice(this.body, word.begin, word.end);
    const lemmas = on(info.lemmaLayer);
    const annotations =
      lemmas.filter((s) => s.value != null && s.value !== (forms.get(s.tokens[0]) ?? surface))
        .length +
      on(info.uposLayer).length +
      on(info.xposLayer).length +
      on(info.featuresLayer).length;
    const lemmaIds = new Set(lemmas.map((s) => s.id));
    const relations = new Set(
      dependencyRelationLayers(info)
        .flatMap((layer) => layer.relations || [])
        .filter((r) => !isSuppressor(r) && (lemmaIds.has(r.source) || lemmaIds.has(r.target)))
        .map((r) => r.id),
    );
    return {
      words: morphemes.length,
      annotations,
      relations,
      forms:
        morphemes.length > 1
          ? formSpans.length
          : formSpans.filter((s) => s.value != null && s.value !== surface).length,
    };
  }

  // What a save of the text deletes on this editor's layers, as the Text
  // Editor asks before it sends one (R44): the tokens wholly inside one of
  // `ranges` (plaid-ui removedStretches: code points of the stored body,
  // `[begin, end, typed]`), their words, the annotations on those words with
  // their forms, and the dependency relations attached to them, and the
  // sentences the save deletes with their fields (R45, see plaid-ui
  // deletesSentenceOrRow: one whose letters all go, unless a stretch that
  // types letters is exactly its text or reaches into it). A
  // sentence's fields are its metadata lines but `sent_id`, `text` and
  // provenance. `{ tokens, words, annotations, relations, sentences,
  // sentenceFields }`.
  textDeleteLoss(ranges) {
    const inside = (tok) => ranges.some(([b, e]) => b <= tok.begin && tok.end <= e);
    const tokens = (this.layerInfo.wordTokenLayer?.tokens || []).filter(inside);
    const sentences = (this.layerInfo.sentenceTokenLayer?.tokens || []).filter((tok) =>
      deletesSentenceOrRow(ranges, tok, this.body),
    );
    const sentenceFields = sentences.reduce((n, tok) => n + sentenceFieldKeys(tok).length, 0);
    const relations = new Set();
    let words = 0;
    let annotations = 0;
    for (const token of tokens) {
      const loss = this._wordLoss(token);
      words += loss.words;
      annotations += loss.annotations + loss.forms;
      for (const id of loss.relations) relations.add(id);
    }
    return {
      tokens: tokens.length,
      words,
      annotations,
      relations: relations.size,
      sentences: sentences.length,
      sentenceFields,
    };
  }

  // Delete a word token (cascades its morphemes and their spans + relations
  // server-side). Locally we mirror the cascade so the UI updates
  // immediately without a refetch.
  async deleteWord(rawWordId) {
    const label = msg('Failed to delete token');
    if (!this._canWrite(label)) return false;
    const wordId = settledId(rawWordId);
    // Optimistic: the word and its cascade go locally before the round trip.
    this._applyRawPatch((next, info) =>
      applyTokenDelete(info.textLayer?.tokenLayers || [], [wordId]),
    );
    return this._queueWrite(label, () => this._client.tokens.delete(settledId(wordId)));
  }

  // Manually create a word (e.g. from a text selection) plus its 1:1
  // morpheme and a default lemma, in one atomic batch. The range is trimmed
  // of whitespace at both ends, and one of whitespace only makes nothing: a
  // FORM holds no space at its ends and is never empty.
  async createWord(rawBegin, rawEnd, textContent) {
    const chars = [...textContent];
    let begin = rawBegin;
    let end = rawEnd;
    while (begin < end && /\s/u.test(chars[begin])) begin += 1;
    while (end > begin && /\s/u.test(chars[end - 1])) end -= 1;
    if (begin >= end) return false;
    const info = this.layerInfo;
    const { textLayer, sentenceTokenLayer, wordTokenLayer, morphemeTokenLayer, lemmaLayer } = info;
    const text = textLayer?.text;
    const sentenceTokens = sentenceTokenLayer?.tokens || [];

    if (!text?.id || !sentenceTokenLayer?.id || !wordTokenLayer?.id || !morphemeTokenLayer?.id) {
      this.refuse(notSetUp('UD token layers missing'));
      return false;
    }

    // A word must land inside some sentence (Sentences is a partitioning
    // layer). If sentences already tile the doc but the selection falls
    // outside every one, refuse — adding a new sentence into an already-
    // tiled doc would break partitioning. Only when no sentences exist yet
    // do we transparently create them: one per run of lines, as Tokenize
    // makes them (newlineSentenceRanges), else, for a selection across a
    // line, one covering the whole text.
    const selRange = { begin, end };
    if (sentenceTokens.length > 0 && !sentenceTokens.some((s) => containsToken(s, selRange))) {
      this.refuse(t('Selection must be inside an existing sentence.'));
      return false;
    }

    const label = msg('Failed to create token');
    if (!this._canWrite(label)) return false;
    // Token offsets are code points; .length is UTF-16 units and overshoots
    // on astral characters.
    const fullLen = cpLength(textContent);
    const lines = sentenceTokens.length === 0 ? newlineSentenceRanges(textContent) : [];
    const acrossLines = lines.length > 0 && !lines.some(([b, e]) => b <= begin && end <= e);
    const sentences = (acrossLines ? [[0, fullLen]] : lines).map(([b, e]) => ({
      id: pendingId(),
      begin: b,
      end: e,
    }));
    const wordRow = { id: pendingId(), begin, end };
    const { word: morpheme, lemma } = newUdWord(
      { begin, end },
      { text: cpSlice(textContent, begin, end) },
      lemmaLayer,
    );

    this._applyRawPatch((next, infoNext) => {
      const push = (layer, key, row) => {
        if (!layer) return;
        if (!Array.isArray(layer[key])) layer[key] = [];
        layer[key].push(row);
      };
      for (const sentence of sentences) {
        push(infoNext.sentenceTokenLayer, 'tokens', { ...sentence });
      }
      push(infoNext.wordTokenLayer, 'tokens', { ...wordRow });
      push(infoNext.morphemeTokenLayer, 'tokens', { ...morpheme });
      if (lemma) push(infoNext.lemmaLayer, 'spans', { ...lemma, tokens: [...lemma.tokens] });
    });

    // One batch, the default lemma span with its morpheme, which it names by
    // the id this page minted.
    return this._queueWrite(label, async () => {
      await this._client.batched(async (b) => {
        if (sentences.length) {
          b.tokens.bulkCreate(
            sentences.map((sentence) => ({
              id: sentence.id,
              tokenLayerId: sentenceTokenLayer.id,
              text: text.id,
              begin: sentence.begin,
              end: sentence.end,
            })),
          );
        }
        b.tokens.bulkCreate([
          { id: wordRow.id, tokenLayerId: wordTokenLayer.id, text: text.id, begin, end },
        ]);
        b.tokens.bulkCreate([
          { id: morpheme.id, tokenLayerId: morphemeTokenLayer.id, text: text.id, begin, end },
        ]);
        if (lemma) {
          b.spans.bulkCreate([
            {
              id: lemma.id,
              spanLayerId: lemmaLayer.id,
              tokens: lemma.tokens,
              value: lemma.value,
              metadata: lemma.metadata,
            },
          ]);
        }
      });
      this._settle(madeAsMinted(sentences, [wordRow, morpheme], lemma ? [lemma] : []));
    });
  }

  // ============================================================
  // Annotation operations (lemma / upos / xpos / form / features)
  // ============================================================

  // Set / update / create an annotation span on a morpheme. For `features`
  // each call creates a new span (multiple features per token allowed);
  // for the other fields the call updates an existing span if one is
  // already attached to the morpheme.
  async updateAnnotation(rawTokenId, field, value) {
    // The words this write makes (`_makeWords`), sent first in its batch.
    const made = this._making;
    const tokenId = settledId(rawTokenId);
    const info = this.layerInfo;
    const layerByField = {
      form: info.formLayer,
      lemma: info.lemmaLayer,
      upos: info.uposLayer,
      xpos: info.xposLayer,
      features: info.featuresLayer,
    };
    if (!Object.prototype.hasOwnProperty.call(layerByField, field)) {
      this.refuse(t('Unknown field: {field}', { field }));
      return false;
    }
    const targetLayer = layerByField[field];
    if (!targetLayer) {
      console.warn(`Layer for ${field} not found, cannot create annotation`);
      return false;
    }

    // UPOS and XPOS hold no space in CoNLL-U, so neither is stored with one.
    // Only a value being changed: one already stored can still be verified
    // by picking it (REV-HFU-5).
    const spaced = spaceRefusal(field, value);
    const stored = (targetLayer.spans || []).find(
      (span) => Array.isArray(span.tokens) && span.tokens.includes(tokenId),
    );
    if (spaced && stored?.value !== value) return this.refuse(spaced);

    // FEATS is the one field whose value has structure, and every write of one
    // lands here, so the pair is read once for all of them (src/utils/feats.js).
    let feature = null;
    if (field === 'features') {
      feature = normalizeFeature(value);
      if (!feature) {
        this.refuse(t('A feature is written Key=Value.'));
        return false;
      }
      const refusal = featureRefusal(feature.pair);
      if (refusal) {
        this.refuse(refusal);
        return false;
      }
    }

    const label = writeLabel(
      msg('Failed to update {field}'),
      { field: fieldName(field) },
      { field: t(fieldName(field)) },
    );
    if (!this._canWrite(label)) return false;
    if (field === 'features') {
      // Adding a name the token already carries overwrites that value rather
      // than creating a duplicate, so the write is keyed by the name alone.
      const { key, pair } = feature;
      const featSpans = targetLayer?.spans || [];
      const existingFeat = featSpans.find(
        (span) =>
          Array.isArray(span.tokens) &&
          span.tokens.includes(tokenId) &&
          normalizeFeature(span.value)?.key === key,
      );
      if (existingFeat) {
        // A person's edit carries the writer's stamp (see the existing-span
        // branch below for the full rationale).
        const verifyFeat = this.writer.valueEditStamp(existingFeat.metadata, {
          changes: !sameStoredValue(existingFeat.value, pair),
          value: pair,
        });
        const ops = metadataOps(verifyFeat);
        // Optimistic overwrite: update the tag locally before the round trip.
        this._showValues([{ id: existingFeat.id, value: pair, ops }]);
        return this._queueWrite(label, async () => {
          const id = settledId(existingFeat.id);
          await this._sendMaking(
            made,
            (c) => this._sendValue(c, 'span', id, pair, ops),
            Boolean(verifyFeat),
          );
        });
      }
      // Optimistic create: the span shows under a pending id until the
      // server's comes back. A new span carries the writer's create stamp
      // (null for a verifier).
      const stamp = this.writer.createStamp;
      const newSpanId = pendingId();
      this._applyRawPatch((next, infoNext) => {
        const featuresLayerDoc =
          infoNext.featuresLayer && infoNext.featuresLayer.id === targetLayer.id
            ? infoNext.featuresLayer
            : infoNext.tokenLayer?.spanLayers?.find((layer) => layer.id === targetLayer.id);
        if (featuresLayerDoc) {
          if (!featuresLayerDoc.spans) featuresLayerDoc.spans = [];
          featuresLayerDoc.spans.push({
            id: newSpanId,
            tokens: [tokenId],
            value: pair,
            ...(stamp ? { metadata: stamp } : {}),
          });
        }
      });
      return this._queueWrite(label, async () => {
        await this._sendMaking(made, (c) =>
          c.spans.create(
            targetLayer.id,
            [settledId(tokenId)],
            pair,
            stamp || undefined,
            undefined,
            { id: newSpanId },
          ),
        );
        this._settle(madeAsMinted(this._madeRows(made), [{ id: newSpanId }]));
      });
    }

    const spans = targetLayer?.spans || [];
    const existingSpan = spans.find(
      (span) => Array.isArray(span.tokens) && span.tokens.includes(tokenId),
    );
    const cleared = value === null || value === undefined || value === '';
    // A stand-in holds no value, so clearing one on it writes nothing, and
    // the word made for it is taken back.
    if (cleared && made?.words.some((w) => w.id === tokenId)) return true;
    if (cleared && field !== 'lemma') {
      // Clearing a UPOS/XPOS/Form cell DELETES the span (like removing a
      // feature) rather than leaving a null-valued span behind, which would
      // still count as an annotation and carry the machine's provenance on a
      // value nobody holds.
      // Lemma is the exception: dependency relations hang off lemma spans,
      // so a cleared lemma keeps its (null-valued) span.
      if (!existingSpan) return true;
      this._applyRawPatch((next, infoNext) => {
        const targetLayerDoc = infoNext.tokenLayer?.spanLayers?.find((layer) =>
          layer.spans?.some((span) => span.id === existingSpan.id),
        );
        if (targetLayerDoc?.spans) {
          targetLayerDoc.spans = targetLayerDoc.spans.filter((s) => s.id !== existingSpan.id);
        }
      });
      return this._queueWrite(label, () =>
        this._sendMaking(made, (c) => c.spans.delete(settledId(existingSpan.id))),
      );
    }
    // A lemma typed on a word this write makes is the person's: the word is
    // made with it, under the writer's stamp, in place of the rule's copy of
    // its form.
    const madeLemma = field === 'lemma' && made?.lemmas.find((l) => l.id === existingSpan?.id);
    if (madeLemma) {
      const stamp = this.writer.createStamp;
      madeLemma.value = value;
      madeLemma.metadata = stamp || undefined;
      this._applyRawPatch((next, infoNext) => {
        const span = infoNext.lemmaLayer?.spans?.find((sp) => sp.id === madeLemma.id);
        if (!span) return;
        span.value = value;
        if (stamp) span.metadata = { ...stamp };
        else delete span.metadata;
      });
      return this._queueWrite(label, async () => {
        await this._sendMaking(made, () => {});
        this._settle(madeAsMinted(this._madeRows(made)));
      });
    }
    if (existingSpan) {
      // A person's edit carries the writer's stamp (provenance write
      // contract rule 3): a verifier's new value makes a machine-made or
      // contributed span theirs, every provenance key gone, and the same
      // value typed again confirms it. A contributor's marks it
      // contributed. Value and metadata land
      // in ONE optimistic patch (single _dataVersion bump, so the styling
      // changes with the value, no double repaint) and one atomic batch
      // (single document-version bump, OCC-safe).
      // A value the producer weighed carries its probability for it.
      const verify = this.writer.valueEditStamp(existingSpan.metadata, {
        changes: !sameStoredValue(existingSpan.value, value),
        value,
      });
      const ops = metadataOps(verify);
      // Optimistic: update the value (+ metadata) locally before the round trip.
      this._showValues([{ id: existingSpan.id, value, ops }]);
      return this._queueWrite(label, async () => {
        const id = settledId(existingSpan.id);
        await this._sendMaking(
          made,
          (c) => this._sendValue(c, 'span', id, value, ops),
          Boolean(verify),
        );
        this._settle(madeAsMinted(this._madeRows(made)));
      });
    }
    // Optimistic create, as above.
    const stamp = this.writer.createStamp;
    const newSpanId = pendingId();
    this._applyRawPatch((next, infoNext) => {
      const targetLayerDoc = infoNext.tokenLayer?.spanLayers?.find(
        (layer) => layer.id === targetLayer.id,
      );
      if (targetLayerDoc) {
        if (!targetLayerDoc.spans) targetLayerDoc.spans = [];
        targetLayerDoc.spans.push({
          id: newSpanId,
          tokens: [tokenId],
          value,
          ...(stamp ? { metadata: stamp } : {}),
        });
      }
    });
    return this._queueWrite(label, async () => {
      await this._sendMaking(made, (c) =>
        c.spans.create(targetLayer.id, [settledId(tokenId)], value, stamp || undefined, undefined, {
          id: newSpanId,
        }),
      );
      this._settle(madeAsMinted(this._madeRows(made), [{ id: newSpanId }]));
    });
  }

  async deleteFeature(rawSpanId) {
    const spanId = settledId(rawSpanId);
    const label = msg('Failed to delete feature');
    if (!this._canWrite(label)) return false;
    // Optimistic: drop the feature tag locally before the round trip.
    this._applyRawPatch((next, info) => {
      const featuresLayerDoc = info.featuresLayer;
      if (featuresLayerDoc && Array.isArray(featuresLayerDoc.spans)) {
        featuresLayerDoc.spans = featuresLayerDoc.spans.filter((span) => span.id !== spanId);
      }
    });
    return this._queueWrite(label, () => this._client.spans.delete(settledId(spanId)));
  }

  // The lemma spans a write's relation endpoints name, each given as a span id
  // OR a morpheme token id (the latter is the common case when called from the
  // annotation grid). A word with no lemma span yet is given one under a
  // pending id: `ids` holds what each endpoint resolved to, `pending` the spans
  // to add locally with `_addPendingSpans` and to create with
  // `_queuePendingSpans`. The same word named twice (a root) is one span.
  _planLemmaSpans(info, candidateIds) {
    const lemmaSpans = info.lemmaLayer?.spans || [];
    const textBody = info.textLayer?.text?.body || '';
    const formSpans = info.formLayer?.spans || [];
    // Made to hang the relation on, by the rule every new word's lemma comes
    // from (newUdWord.js): its Form, else its text, stamped as the rule's.
    // Nobody typed it, so a parser may replace it.
    const pending = [];
    const ids = candidateIds.map((given) => {
      if (!given || given === 'ROOT') return null;
      // An id the screen still holds from before the server answered.
      const candidateId = settledId(given);
      const existingById = lemmaSpans.find((span) => span.id === candidateId);
      if (existingById) return existingById.id;
      // Span `tokens` is a flat array of token ids.
      const tokenId = candidateId;
      const existingByToken = lemmaSpans.find(
        (span) => Array.isArray(span.tokens) && span.tokens.includes(tokenId),
      );
      if (existingByToken) return existingByToken.id;
      const planned = pending.find((span) => span.tokens[0] === tokenId);
      if (planned) return planned.id;
      const token = info.tokenLayer?.tokens?.find((tok) => tok.id === tokenId);
      const form = formSpans.find((sp) => sp.tokens?.includes(tokenId))?.value;
      const span = lemmaFromForm(tokenId, {
        form,
        text: token ? cpSlice(textBody, token.begin, token.end) : '',
      });
      pending.push(span);
      return span.id;
    });
    return { ids, pending };
  }

  _addPendingSpans(infoNext, pending) {
    const lemmaLayerDoc = infoNext.lemmaLayer;
    if (!lemmaLayerDoc || pending.length === 0) return;
    if (!Array.isArray(lemmaLayerDoc.spans)) lemmaLayerDoc.spans = [];
    lemmaLayerDoc.spans.push(...pending.map((span) => ({ ...span })));
  }

  // Queue the planned spans on batch `b`, each under the id this page minted,
  // so the relation queued after them in the same batch can name it.
  _queuePendingSpans(b, info, pending) {
    for (const span of pending) {
      b.spans.create(
        info.lemmaLayer.id,
        span.tokens.map(settledId),
        span.value,
        span.metadata || undefined,
        undefined,
        { id: span.id },
      );
    }
  }

  // ----- words with no UD word yet (sentenceRows.js) -----
  //
  // A token another app made has no UD word under it until the first write on
  // it, which makes it in the same batch as itself, as igt makes a word's
  // first morpheme. Nothing makes one on open. The writes that name a word
  // (MAKES_WORDS below) are handed the ids they name with every stand-in made:
  // its word and lemma shown under ids this page mints (`newUdWord`), and the
  // stand-in's id settled to the word's, so a cell or an editor still holding
  // it names the word made and keeps its React key (pendingIds `stableKey`).
  // The write sends the made rows first in its own batch (`_queueNewWords`).

  // `ids` with every stand-in among them made, and what was made (null for
  // nothing): `{ words, lemmas, queued }`. A `refusal` when a stand-in's token
  // holds several UD words now, which makes nothing.
  _makeWords(ids) {
    const info = this.layerInfo;
    const { morphemeTokenLayer, wordTokenLayer, lemmaLayer, textLayer } = info;
    const stored = new Set((morphemeTokenLayer?.tokens || []).map((tok) => tok.id));
    const words = [];
    const lemmas = [];
    const madeFor = new Map();
    let split = false;
    const resolved = ids.map((id) => {
      if (!isVirtualWordId(id)) return id;
      // Made by an earlier write, while the screen still held the stand-in.
      const earlier = settledId(id);
      if (earlier !== id && stored.has(earlier)) return earlier;
      if (madeFor.has(id)) return madeFor.get(id);
      const token = (wordTokenLayer?.tokens || []).find((tok) => tok.id === standInTokenId(id));
      if (!token || !morphemeTokenLayer?.id || !textLayer?.text?.id) return id;
      // A reload since the screen took the stand-in may have brought the
      // token's UD word from another tab: it names that word, and a token
      // split into several since names none of them.
      const now = (morphemeTokenLayer.tokens || []).filter((tok) => containsToken(token, tok));
      if (now.length === 1) return now[0].id;
      if (now.length > 1) {
        split = true;
        return id;
      }
      const form = cpSlice(this.body, token.begin, token.end);
      const { word, lemma } = newUdWord(
        { begin: token.begin, end: token.end, precedence: 0 },
        { text: form },
        lemmaLayer,
      );
      words.push(word);
      if (lemma) lemmas.push(lemma);
      madeFor.set(id, word.id);
      return word.id;
    });
    if (split) return { ids: resolved, made: null, refusal: WORD_SPLIT_SINCE };
    if (!words.length) return { ids: resolved, made: null };
    recordSettled(madeFor);
    this._applyRawPatch((next, infoNext) => {
      const layer = infoNext.morphemeTokenLayer;
      layer.tokens = [...(layer.tokens || []), ...words.map((w) => ({ ...w }))];
      if (lemmas.length && infoNext.lemmaLayer) {
        const spans = infoNext.lemmaLayer;
        spans.spans = [
          ...(spans.spans || []),
          ...lemmas.map((l) => ({ ...l, tokens: [...l.tokens] })),
        ];
      }
    });
    return { ids: resolved, made: { words, lemmas, queued: false } };
  }

  // Takes back what `_makeWords` showed, for a write that sent nothing.
  _unmakeWords(made) {
    const ids = new Set([...made.words, ...made.lemmas].map((r) => r.id));
    this._applyRawPatch((next, infoNext) => {
      const layer = infoNext.morphemeTokenLayer;
      if (layer?.tokens) layer.tokens = layer.tokens.filter((tok) => !ids.has(tok.id));
      const lemmas = infoNext.lemmaLayer;
      if (lemmas?.spans) lemmas.spans = lemmas.spans.filter((sp) => !ids.has(sp.id));
    });
  }

  // A write that makes words is queued: what it made is its to send.
  // A write's label is the English message (writeLabel.js): the screen is
  // shown its translation, and the audit log the English operation.
  _queueWrite(label, send, named = operationOf(label), options) {
    if (this._making) this._making.queued = true;
    return super._queueWrite(shownLabel(label), send, named, options);
  }

  _canWrite(label) {
    return super._canWrite(shownLabel(label));
  }

  // The words `made` names and their lemmas, first on batch `b`.
  _queueNewWords(b, made) {
    if (!made) return;
    const { morphemeTokenLayer, lemmaLayer, textLayer } = this.layerInfo;
    b.tokens.bulkCreate(
      made.words.map(({ id, begin, end, precedence }) => ({
        id,
        tokenLayerId: morphemeTokenLayer.id,
        text: textLayer.text.id,
        begin,
        end,
        precedence,
      })),
    );
    if (made.lemmas.length) {
      b.spans.bulkCreate(
        made.lemmas.map(({ id, tokens, value, metadata }) => ({
          id,
          spanLayerId: lemmaLayer.id,
          tokens,
          value,
          metadata,
        })),
      );
    }
  }

  // The rows `made` names, for `_settle`.
  _madeRows(made) {
    return made ? [...made.words, ...made.lemmas] : [];
  }

  // Sends `ops` on the client, or in one batch after the words `made` names.
  // `batch` for ops that are more than one request.
  _sendMaking(made, ops, batch = false) {
    if (made) {
      return this._client.batched(async (b) => {
        this._queueNewWords(b, made);
        ops(b);
      });
    }
    return batch ? this._client.batched(async (b) => ops(b)) : ops(this._client);
  }

  // Suppressors lying over these pairs (enhancedGraph.js, suppressorIdsOver).
  // A suppressor says the enhanced graph leaves out the basic relation over
  // its pair, so it goes when that relation goes, in the same batch.
  _suppressorIdsOver(info, pairs) {
    return suppressorIdsOver(pairs, info.enhancedRelationLayer?.relations);
  }

  // The refusal for a relation label with a space in it, unless a relation
  // into the same word already holds that label: a new head keeps the stored
  // label, and the person typed nothing (REV-HFU-5). `target` is a lemma span
  // id or a word's token id, as the writers below take it.
  _newLabelRefusal(target, deprel) {
    const spaced = spaceRefusal('deprel', deprel);
    if (!spaced) return null;
    const info = this.layerInfo;
    const id = settledId(target);
    const lemma = (info.lemmaLayer?.spans || []).find(
      (span) => span.id === id || (Array.isArray(span.tokens) && span.tokens.includes(id)),
    );
    const kept =
      lemma &&
      dependencyRelationLayers(info).some((layer) =>
        (layer.relations || []).some((r) => r.target === lemma.id && r.value === deprel),
      );
    return kept ? null : spaced;
  }

  // Create (or replace) a dependency relation between two lemma spans.
  // Source/target may be span ids OR morpheme token ids (the latter is the
  // common case when called from the annotation grid). Special value
  // 'ROOT' marks the dependency root, which is encoded as a self-loop on
  // the target span.
  async createRelation(sourceSpanId, targetSpanId, deprel) {
    const made = this._making;
    const info = this.layerInfo;
    const spaced = this._newLabelRefusal(targetSpanId, deprel);
    if (spaced) return this.refuse(spaced);
    if (!info.relationLayer) {
      this.refuse(notSetUp('UD relation layer missing'));
      return false;
    }
    if (!info.lemmaLayer) {
      this.refuse(notSetUp('UD lemma layer missing'));
      return false;
    }

    const label = msg('Failed to create relation');
    if (!this._canWrite(label)) return false;
    // Optimistic, as every write is: the relation (and a lemma span for a
    // word that had none) shows under a pending id before the round trip,
    // and the server's ids are swapped in when it answers.
    const {
      ids: [resolvedSourceId, resolvedTargetId],
      pending,
    } = this._planLemmaSpans(info, [sourceSpanId, targetSpanId]);

    if (!resolvedSourceId || !resolvedTargetId) {
      console.warn('Unable to create relation because lemma spans could not be resolved:', {
        sourceSpanId,
        targetSpanId,
      });
      return false;
    }

    // Replace atomically: delete any existing incoming relations to the
    // target (one head per node) and create the new relation in ONE batch,
    // so a mid-flight failure can't leave the node headless (deletes landed,
    // create didn't) or double-headed (delete failed, create landed).
    const incomingRelations = (info.relationLayer.relations || []).filter(
      (rel) => rel.target === resolvedTargetId,
    );
    // Every suppressor this write makes meaningless: the ones over the
    // incoming relations it REPLACES, and any already lying over the pair it
    // CREATES. The second guards against a writer outside this app (a script
    // on the Python client, say) that moved a basic relation and left its
    // suppressor: a person redrawing that very arc would otherwise see it
    // born faded, with no enhanced head and nothing on screen saying why.
    // A relabel of the relation it replaces (a suppressor and the extras over
    // its pair, enhancedGraph.js) moves to the new head with it, so the word
    // keeps its enhanced label. Those rows are kept, not swept. A root is no
    // head to move a relabel to or from: made the root, a word's relabel
    // stays with its old head, as when its relation is deleted (the
    // suppressor goes, the extras stay), and `obl:on` never becomes a root.
    const relabel =
      resolvedSourceId === resolvedTargetId
        ? []
        : incomingRelations
            .filter((rel) => rel.source !== rel.target)
            .flatMap((rel) => relabelRowsOver(rel, info.enhancedRelationLayer?.relations));
    const relabelIds = new Set(relabel.map((r) => r.id));
    const moved = relabel.filter((r) => r.source !== resolvedSourceId);
    // A moved extra is the writer's, as the re-pointed relation is.
    const movedStamps = new Map(
      moved
        .filter((r) => !isSuppressor(r))
        .map((r) => [r.id, this.writer.repointStamp(r.metadata)])
        .filter(([, stamp]) => stamp),
    );
    const staleSuppressors = this._suppressorIdsOver(info, [
      ...incomingRelations,
      { source: resolvedSourceId, target: resolvedTargetId },
    ]).filter((id) => !relabelIds.has(id));
    const finalDeprel = deprel || (resolvedSourceId === resolvedTargetId ? 'root' : 'dep');
    // A re-pointed head is a person's relation: it carries the writer's
    // create stamp (null for a verifier, so a verifier's stays plain).
    const relStamp = this.writer.createStamp;
    const relationId = pendingId();
    this._applyRawPatch((next, infoNext) => {
      this._addPendingSpans(infoNext, pending);
      const relLayer = infoNext.relationLayer;
      if (!relLayer) return;
      if (!Array.isArray(relLayer.relations)) relLayer.relations = [];
      relLayer.relations = relLayer.relations.filter((rel) => rel.target !== resolvedTargetId);
      relLayer.relations.push({
        id: relationId,
        source: resolvedSourceId,
        target: resolvedTargetId,
        value: finalDeprel,
        ...(relStamp ? { metadata: relStamp } : {}),
      });
      const enhanced = infoNext.enhancedRelationLayer;
      if ((staleSuppressors.length || moved.length) && Array.isArray(enhanced?.relations)) {
        enhanced.relations = enhanced.relations
          .filter((r) => !staleSuppressors.includes(r.id))
          .map((r) => {
            if (!moved.some((m) => m.id === r.id)) return r;
            const stamp = movedStamps.get(r.id);
            return {
              ...r,
              source: resolvedSourceId,
              ...(stamp ? { metadata: mergeMetadata(r.metadata, stamp) } : {}),
            };
          });
      }
    });

    return this._queueWrite(label, async () => {
      await this._client.batched(async (b) => {
        this._queueNewWords(b, made);
        this._queuePendingSpans(b, info, pending);
        incomingRelations.forEach((rel) => b.relations.delete(settledId(rel.id)));
        staleSuppressors.forEach((id) => b.relations.delete(settledId(id)));
        moved.forEach((r) => b.relations.setSource(settledId(r.id), settledId(resolvedSourceId)));
        movedStamps.forEach((stamp, id) =>
          b.relations.patchMetadata(settledId(id), metadataOps(stamp)),
        );
        b.relations.create(
          info.relationLayer.id,
          settledId(resolvedSourceId),
          settledId(resolvedTargetId),
          finalDeprel,
          relStamp || undefined,
          undefined,
          { id: relationId },
        );
      });
      this._settle(madeAsMinted(this._madeRows(made), pending, [{ id: relationId }]));
    });
  }

  // Add an edge to the ENHANCED graph: one the basic tree does not have. Same
  // endpoints as createRelation takes, a self-loop for a root included. Unlike
  // the tree, the graph lets a word have any number of heads, so nothing is
  // replaced.
  //
  // Drawn over the very pair a basic relation already joins, the edge is a
  // RELABEL (`nmod` in the tree, `nmod:of` in the graph), so the basic relation
  // is suppressed in the same batch. The rare graph that wants both labels over
  // one pair gets there by lifting the suppression afterwards.
  //
  // Resolves to the new relation's id (so the tree can open its label), to null
  // when that exact edge already exists, and to false on failure.
  async createEnhancedRelation(sourceSpanId, targetSpanId, deprel) {
    const made = this._making;
    const info = this.layerInfo;
    const spaced = this._newLabelRefusal(targetSpanId, deprel);
    if (spaced) return this.refuse(spaced);
    if (!info.enhancedRelationLayer) {
      this.refuse(notSetUp('UD enhanced relation layer missing'));
      return false;
    }
    if (!info.lemmaLayer) {
      this.refuse(notSetUp('UD lemma layer missing'));
      return false;
    }

    const label = msg('Failed to create enhanced relation');
    if (!this._canWrite(label)) return false;
    // Optimistic, for createRelation's reason.
    const {
      ids: [source, target],
      pending,
    } = this._planLemmaSpans(info, [sourceSpanId, targetSpanId]);
    if (!source || !target) return null;

    const rows = info.enhancedRelationLayer.relations || [];
    const basicOverPair = (info.relationLayer?.relations || []).find(
      (rel) => rel.source === source && rel.target === target,
    );
    const value = deprel || basicOverPair?.value || (source === target ? 'root' : 'dep');
    const sameEdge = (r) => r.source === source && r.target === target;
    if (rows.some((r) => sameEdge(r) && !isSuppressor(r) && r.value === value)) return null;
    // The tree's own edge, under its own label, is in the enhanced graph
    // already: nothing to write, rather than a suppressor and its twin.
    if (basicOverPair?.value === value && !rows.some(sameEdge)) return null;

    const suppress = Boolean(basicOverPair) && !rows.some(sameEdge);
    const stamp = this.writer.createStamp;
    const suppressorId = suppress ? pendingId() : null;
    const edgeId = pendingId();
    this._applyRawPatch((next, infoNext) => {
      this._addPendingSpans(infoNext, pending);
      const layer = infoNext.enhancedRelationLayer;
      if (!layer) return;
      if (!Array.isArray(layer.relations)) layer.relations = [];
      if (suppressorId) {
        layer.relations.push({
          id: suppressorId,
          source,
          target,
          value: null,
          metadata: { [SUPPRESS_KEY]: true, ...stamp },
        });
      }
      layer.relations.push({
        id: edgeId,
        source,
        target,
        value,
        ...(stamp ? { metadata: stamp } : {}),
      });
    });

    const ok = await this._queueWrite(label, async () => {
      await this._client.batched(async (b) => {
        this._queueNewWords(b, made);
        this._queuePendingSpans(b, info, pending);
        if (suppress) {
          b.relations.create(
            info.enhancedRelationLayer.id,
            settledId(source),
            settledId(target),
            null,
            { [SUPPRESS_KEY]: true, ...stamp },
            undefined,
            { id: suppressorId },
          );
        }
        b.relations.create(
          info.enhancedRelationLayer.id,
          settledId(source),
          settledId(target),
          value,
          stamp || undefined,
          undefined,
          { id: edgeId },
        );
      });
      this._settle(
        madeAsMinted(
          this._madeRows(made),
          pending,
          [{ id: edgeId }],
          suppressorId ? [{ id: suppressorId }] : [],
        ),
      );
    });
    return ok ? settledId(edgeId) : false;
  }

  // Say whether the enhanced graph has this BASIC relation. It does unless a
  // suppressor lies over it, so this creates or deletes that one row.
  async setRelationSuppressed(rawRelationId, suppressed) {
    const relationId = settledId(rawRelationId);
    const info = this.layerInfo;
    if (!info.enhancedRelationLayer) {
      this.refuse(notSetUp('UD enhanced relation layer missing'));
      return false;
    }
    const basic = (info.relationLayer?.relations || []).find((r) => r.id === relationId);
    if (!basic) return false;
    const existing = suppressorFor(basic, info.enhancedRelationLayer.relations);
    if (Boolean(existing) === Boolean(suppressed)) return true;

    const label = msg('Failed to update the enhanced graph');
    if (!this._canWrite(label)) return false;
    if (existing) {
      // Optimistic, as every delete is.
      this._applyRawPatch((next, infoNext) => {
        const layer = infoNext.enhancedRelationLayer;
        if (!Array.isArray(layer?.relations)) return;
        layer.relations = layer.relations.filter((r) => r.id !== existing.id);
      });
      return this._queueWrite(label, () => this._client.relations.delete(settledId(existing.id)));
    }
    // Optimistic too: the suppressor shows under a pending id. Leaving an
    // edge out is a person's edit, so it carries the writer's stamp (R34).
    const id = pendingId();
    const stamp = this.writer.createStamp;
    this._applyRawPatch((next, infoNext) => {
      const layer = infoNext.enhancedRelationLayer;
      if (!layer) return;
      if (!Array.isArray(layer.relations)) layer.relations = [];
      layer.relations.push({
        id,
        source: basic.source,
        target: basic.target,
        value: null,
        metadata: { [SUPPRESS_KEY]: true, ...stamp },
      });
    });
    return this._queueWrite(label, async () => {
      const created = await this._client.relations.create(
        info.enhancedRelationLayer.id,
        settledId(basic.source),
        settledId(basic.target),
        null,
        { [SUPPRESS_KEY]: true, ...stamp },
        undefined,
        { id },
      );
      this._settle(new Map([[id, createdId(created)]]));
    });
  }

  // A relation's label, in the tree or in the enhanced layer: the id says which.
  async updateRelation(rawRelationId, deprel) {
    const relationId = settledId(rawRelationId);
    const spaced = spaceRefusal('deprel', deprel);
    const stored = dependencyRelationLayers(this.layerInfo)
      .flatMap((layer) => layer.relations || [])
      .find((r) => r.id === relationId);
    if (spaced && stored?.value !== deprel) return this.refuse(spaced);
    const label = msg('Failed to update relation');
    if (!this._canWrite(label)) return false;
    // A person's new label makes a machine relation theirs, and the same
    // label again confirms it (provenance write contract, as
    // updateAnnotation): one optimistic patch, one atomic batch.
    const existing = dependencyRelationLayers(this.layerInfo)
      .flatMap((layer) => layer.relations || [])
      .find((r) => r.id === relationId);
    const verify = this.writer.valueEditStamp(existing?.metadata, {
      changes: !sameStoredValue(existing?.value, deprel),
      value: deprel,
    });
    // Optimistic: reflect the new value immediately, BEFORE the round trip,
    // so the label doesn't flash the previous value while the save is in
    // flight. On failure, the queue reloads from the server and reverts.
    return this._writeValue('relation', relationId, deprel, metadataOps(verify), label);
  }

  // Delete a relation from the tree or from the enhanced layer. Either way it
  // takes with it a suppressor the delete leaves saying nothing:
  //
  //   - a BASIC relation takes the suppressor lying over it, which said the
  //     graph left that relation out and now has no relation to leave out.
  //   - an EXTRA that was the only one over a pair the tree joins takes it
  //     too. That shape is a RELABEL (`nmod` in the tree, `nmod:of` in the
  //     graph, stored as a suppressor plus an extra), and deleting the label
  //     asks for the label to go, not for the word to be cut out of the
  //     enhanced graph, so the tree's relation comes back into it. Grew's
  //     `del_edge` reads the same condition (rewrite/diff.js, `relabelUndone`).
  //     A pair whose suppressor stands alone is a plain leaving-out, which
  //     this must not undo.
  async deleteRelation(rawRelationId) {
    const relationId = settledId(rawRelationId);
    const label = msg('Failed to delete relation');
    if (!this._canWrite(label)) return false;
    const info = this.layerInfo;
    const basic = (info.relationLayer?.relations || []).find((r) => r.id === relationId);
    const rows = info.enhancedRelationLayer?.relations || [];
    const extra = basic ? null : rows.find((r) => r.id === relationId && !isSuppressor(r));
    const lastExtraOverPair =
      extra &&
      !rows.some(
        (r) =>
          r.id !== relationId &&
          !isSuppressor(r) &&
          r.source === extra.source &&
          r.target === extra.target,
      );
    const freed = basic || (lastExtraOverPair ? extra : null);
    const doomed = new Set([relationId, ...(freed ? this._suppressorIdsOver(info, [freed]) : [])]);
    // Optimistic: drop the arc locally before the round trip.
    this._applyRawPatch((next, infoNext) => {
      for (const relLayer of dependencyRelationLayers(infoNext)) {
        if (!Array.isArray(relLayer.relations)) continue;
        relLayer.relations = relLayer.relations.filter((r) => !doomed.has(r.id));
      }
    });
    return this._queueWrite(label, async () => {
      if (doomed.size === 1) {
        await this._client.relations.delete(settledId(relationId));
      } else {
        await this._client.batched(async (b) => {
          for (const id of doomed) b.relations.delete(settledId(id));
        });
      }
    });
  }

  // Confirm the proposals on the given tokens WITHOUT changing their values:
  // merge the writer's confirm stamp on every span (form/lemma/upos/xpos/
  // features) and incoming dependency relation this writer reviews, so a later
  // re-parse's protect-guard leaves the reviewed material alone. For a verifier
  // that is provConfirmed on machine-made or contributed material; a
  // contributor's acceptance of a machine proposal records it as their
  // contribution. Anything else is skipped (confirmStamp returns null). Used by
  // the editor's per-token Ctrl+Enter and per-sentence "Accept predictions"
  // gestures.
  async confirmTokens(tokenIds) {
    const idSet = new Set(tokenIds || []);
    if (idSet.size === 0) return false;
    const label = msg('Failed to accept annotations');
    if (!this._canWrite(label)) return false;
    const info = this.layerInfo;
    const spanLayers = [
      info.formLayer,
      info.lemmaLayer,
      info.uposLayer,
      info.xposLayer,
      info.featuresLayer,
    ].filter(Boolean);

    // A value off a closed list is exempt from the list while it is the
    // machine's, and refused once it is accepted, which refused the whole
    // batch. Such a value is left unreviewed, and the rest is accepted.
    const validators = makeValidators(info);
    const closedField = new Map([
      [info.uposLayer?.id, ['UPOS', validators.upos]],
      [info.xposLayer?.id, ['XPOS', validators.xpos]],
    ]);
    const left = [];

    // Machine-unverified spans on the target tokens.
    const spanPatchById = new Map();
    for (const layer of spanLayers) {
      const [label, refuse] = closedField.get(layer.id) || [];
      for (const span of layer.spans || []) {
        if (Array.isArray(span.tokens) && span.tokens.some((tok) => idSet.has(tok))) {
          // An empty machine lemma holds nothing to accept (REV-JOIN20-2).
          if (layer === info.lemmaLayer && isEmptyMachineLemma(span)) continue;
          const verify = this.writer.confirmStamp(span.metadata);
          if (!verify) continue;
          if (refuse?.(span.value)) left.push({ label, value: span.value, token: span.tokens[0] });
          else spanPatchById.set(span.id, verify);
        }
      }
    }

    // Incoming dependency relations: the dependent is the relation's TARGET
    // lemma span, so map target span → its tokens and match against the set.
    const lemmaTokensBySpan = new Map(
      (info.lemmaLayer?.spans || []).map((s) => [s.id, s.tokens || []]),
    );
    const relPatchById = new Map();
    for (const layer of dependencyRelationLayers(info)) {
      const basic = layer.id === info.relationLayer?.id;
      for (const rel of layer.relations || []) {
        const targetTokens = lemmaTokensBySpan.get(rel.target) || [];
        if (targetTokens.some((tok) => idSet.has(tok))) {
          const verify = this.writer.confirmStamp(rel.metadata);
          if (!verify) continue;
          if (basic && validators.deprel(rel.value)) {
            left.push({ label: 'DEPREL', value: rel.value, token: targetTokens[0] });
          } else relPatchById.set(rel.id, verify);
        }
      }
    }
    if (left.length) {
      this.clearError();
      this.setError(this._offListLeft(left));
    }

    // Nothing to confirm. A value left on a closed list is not confirmed, so
    // the caller does not move on as if it were.
    if (spanPatchById.size === 0 && relPatchById.size === 0) return left.length === 0;

    // Optimistic: stamp confirmed locally so the inferred styling clears now.
    const landed = await this._stampRows(
      [
        ...[...spanPatchById].map(([id, patch]) => ['span', id, patch]),
        ...[...relPatchById].map(([id, patch]) => ['relation', id, patch]),
      ],
      label,
      'Accept predicted annotations', // i18n-ignore: an audit label, sent to the server
      { kind: 'review' },
    );
    return landed && left.length === 0;
  }

  // What Accept left unreviewed for being off a closed list: each value, its
  // list and its word, the first few of them.
  _offListLeft(left) {
    // A word is named by its form, else its text: a part of a multi-word
    // token is `de`, not the `del` it spans.
    const wanted = new Set(left.map((l) => l.token));
    const forms = new Map();
    for (const sentence of this.sentences || []) {
      for (const entry of sentence.tokens || []) {
        if (wanted.has(entry.token.id)) forms.set(entry.token.id, entry.tokenForm);
      }
    }
    const items = left.map(({ label, value, token }) => {
      const form = forms.get(token) || '';
      return form ? `${value} (${label}, ${form})` : `${value} (${label})`;
    });
    const shown = items.slice(0, 5).join(', ');
    return items.length > 5
      ? t('Not on the list, not accepted: {values}, and {more} more.', {
          values: shown,
          more: items.length - 5,
        })
      : t('Not on the list, not accepted: {values}.', { values: shown });
  }

  // Throw away the unreviewed MACHINE proposal on the given tokens: delete the
  // machine-made spans (form/lemma/upos/xpos/features) and machine-made
  // incoming dependency relations, and leave everything else exactly as it is.
  // The mirror of confirmTokens, for a proposal that is wrong wholesale rather
  // than worth correcting cell by cell. Used by the editor's per-word
  // Ctrl/Cmd+Backspace and per-sentence "Discard predictions" gestures.
  //
  // MACHINE material only, for every writer: narrower than plaid-igt, whose
  // discard takes whatever that writer reviews and so lets a verifier delete a
  // contributor's hand annotation with one chord. The convention's own rule is
  // that a contributor's work is a person's work, and a gesture that throws it
  // away without naming it is not one to give a keyboard shortcut. A verifier
  // who disagrees with a contributor still edits the cell.
  //
  // A lemma span is the tree's node: deleting one takes its relations with it.
  // So a machine lemma span that anchors a relation this gesture is NOT
  // deleting (a head someone re-pointed by hand) is kept, and only its value
  // would have been the machine's. Losing a person's relation to a cascade is
  // the one way this gesture could destroy work.
  async discardTokens(tokenIds) {
    const idSet = new Set(tokenIds || []);
    if (idSet.size === 0) return false;
    const label = msg('Failed to discard predictions');
    if (!this._canWrite(label)) return false;
    const info = this.layerInfo;

    // Machine-made incoming relations first: the dependent is the
    // relation's TARGET lemma span.
    const lemmaTokensBySpan = new Map(
      (info.lemmaLayer?.spans || []).map((s) => [s.id, s.tokens || []]),
    );
    const relIds = new Set();
    const keptRelSpanIds = new Set();
    const allRelations = dependencyRelationLayers(info).flatMap((l) => l.relations || []);
    for (const rel of allRelations) {
      // A suppressor is a note about a basic relation, not anybody's
      // annotation of these words: it keeps nothing alive, and it goes
      // with the relation it lies over (below).
      if (isSuppressor(rel)) continue;
      if (!isMachine(rel.metadata)) {
        // Somebody vouched for this one. Both its anchors have to survive.
        keptRelSpanIds.add(rel.source);
        keptRelSpanIds.add(rel.target);
        continue;
      }
      const targetTokens = lemmaTokensBySpan.get(rel.target) || [];
      if (targetTokens.some((tok) => idSet.has(tok))) relIds.add(rel.id);
      // A machine relation anchored elsewhere on a lemma span this gesture
      // deletes goes with it. It is the same machine's proposal, and the
      // optimistic patch below drops it so the tree matches the server.
    }

    // Machine-made spans on the target tokens, minus any lemma span a
    // surviving relation still hangs on.
    const spanIds = new Set();
    for (const layer of [
      info.formLayer,
      info.lemmaLayer,
      info.uposLayer,
      info.xposLayer,
      info.featuresLayer,
    ].filter(Boolean)) {
      const isLemma = layer.id === info.lemmaLayer?.id;
      for (const span of layer.spans || []) {
        if (!Array.isArray(span.tokens) || !span.tokens.some((tok) => idSet.has(tok))) continue;
        if (!isMachine(span.metadata)) continue;
        if (isLemma && keptRelSpanIds.has(span.id)) continue;
        spanIds.add(span.id);
      }
    }

    if (spanIds.size === 0 && relIds.size === 0) return true; // nothing to discard

    const discardedBasic = (info.relationLayer?.relations || []).filter((rel) =>
      relIds.has(rel.id),
    );
    // And the one over a pair whose every extra goes, as `deleteRelation`
    // does: the tree's relation comes back into the enhanced graph.
    const extras = extraEdges(info.enhancedRelationLayer?.relations);
    const freed = extras.filter(
      (rel) =>
        relIds.has(rel.id) &&
        !extras.some(
          (r) => !relIds.has(r.id) && r.source === rel.source && r.target === rel.target,
        ),
    );
    for (const id of this._suppressorIdsOver(info, [...discardedBasic, ...freed])) relIds.add(id);

    // Optimistic: a delete, so the grid empties now and the queue
    // reloads on failure.
    this._applyRawPatch((next, infoNext) => {
      for (const layer of [
        infoNext.formLayer,
        infoNext.lemmaLayer,
        infoNext.uposLayer,
        infoNext.xposLayer,
        infoNext.featuresLayer,
      ]) {
        if (layer && Array.isArray(layer.spans)) {
          layer.spans = layer.spans.filter((span) => !spanIds.has(span.id));
        }
      }
      for (const relLayer of dependencyRelationLayers(infoNext)) {
        if (!Array.isArray(relLayer.relations)) continue;
        relLayer.relations = relLayer.relations.filter(
          (rel) => !relIds.has(rel.id) && !spanIds.has(rel.source) && !spanIds.has(rel.target),
        );
      }
    });

    return this._queueWrite(
      label,
      () =>
        this._client.batched(async (b) => {
          // Relations before spans: a relation whose anchor span is already
          // gone is gone too, and deleting it twice is a 404.
          for (const id of relIds) b.relations.delete(settledId(id));
          for (const id of spanIds) b.spans.delete(settledId(id));
        }),
      'Discard predicted annotations', // i18n-ignore: an audit label, sent to the server
    );
  }

  // ============================================================
  // CoNLL-U export
  // ============================================================

  // Serialize the current document state to CoNLL-U text. Result is cached
  // per version so repeated calls between mutations are free.
  // Every declared write (WRITES) runs here: refused while the project is
  // not set up for UD, and over a stand-in word it makes the word first
  // (`_makeWords`) or refuses. A grid value goes again by itself past another
  // user's value on another word (BY_ENTITY).
  async _runWrite(name, write, args) {
    const send = (sent) =>
      BY_ENTITY.has(name)
        ? this.resendsByEntity(() => write.apply(this, sent))
        : write.apply(this, sent);
    if (!this._asOf && !this.layerInfo.isConfigured) {
      return this.refuse(t('This project is not set up for UD.'));
    }
    if (SKIPS_STAND_INS.has(name)) {
      args[0] = (args[0] || []).filter((id) => !isVirtualWordId(id));
      return send(args);
    }
    const at = MAKES_WORDS[name];
    // A past state or a deleted document makes nothing: the write refuses.
    const { ids, made, refusal } =
      at && !this._asOf && !this._deleted
        ? this._makeWords(at.map((i) => args[i]))
        : { ids: null, made: null };
    if (refusal) return this.refuse(t(refusal));
    if (ids) at.forEach((i, k) => (args[i] = ids[k]));
    if (args.some(namesStandIn)) {
      if (made) this._unmakeWords(made);
      return this.refuse(t('This word is not stored yet.'));
    }
    // Read by the write before its first await (`_making`), and marked when
    // it queues: one that sends nothing takes the words back.
    this._making = made;
    let sent;
    try {
      sent = send(args);
    } finally {
      this._making = null;
    }
    if (made && !made.queued) this._unmakeWords(made);
    return sent;
  }

  toConllu() {
    return this._derived('conllu', () => this._buildConllu());
  }

  // The serializer is `buildConllu`, which needs nothing but these three.
  // An unconfigured document hands it no rows: `sentences` is the whole grid
  // model, and building one for a document that answers with a sentinel line
  // is work nobody reads. The sentinel itself stays in the serializer, so
  // there is one place that writes it.
  _buildConllu() {
    const info = this.layerInfo;
    const sentences = info.isConfigured ? this.sentences : null;
    return buildConllu({ name: this.name, layerInfo: info, sentences });
  }

  // What the file the export writes cannot say (conlluSerialize.js), one line
  // each. Cached with the text it is about.
  conlluLosses() {
    return this._derived('conlluLosses', () =>
      this.layerInfo.isConfigured
        ? conlluLosses({
            sentences: this.sentences,
            sentenceTokens: this.layerInfo.sentenceTokenLayer?.tokens,
            body: this.body,
          })
        : [],
    );
  }
}

// UD's own writes, each refused at one door before it plans anything, in a
// project UD has not adopted, which is only looked at. Its sentences and words
// may be another app's, and a Clear tokens there took that app's annotation
// with them. The document's own writes (rename, copy, text direction, delete)
// are the shared Details page's and are not UD's, so they stay as they are in
// every other app.
//
// A word with no UD word yet (sentenceRows.js) is named by a stand-in id. The
// writes that name a word make it (`_makeWords`), each argument MAKES_WORDS
// lists. Accept and Discard leave stand-ins out, since a sentence's Accept
// names every word in it and a stand-in holds nothing to accept. Any other
// write given one names no token, and is refused.
const UD_WRITES = [
  'setDocumentMetadata',
  'setSentenceMetadata',
  'saveText',
  'tokenize',
  'clearTokens',
  'toggleSentenceBoundary',
  'setWordMorphemes',
  'deleteWord',
  'createWord',
  'updateAnnotation',
  'deleteFeature',
  'createRelation',
  'createEnhancedRelation',
  'setRelationSuppressed',
  'updateRelation',
  'deleteRelation',
  'confirmTokens',
  'discardTokens',
];
const WORD_SPLIT_SINCE = msg('This word is now split into several words.');
const SKIPS_STAND_INS = new Set(['confirmTokens', 'discardTokens']);
// The arguments that name a word, by write.
const MAKES_WORDS = {
  updateAnnotation: [0],
  createRelation: [0, 1],
  createEnhancedRelation: [0, 1],
};
// A grid value on a word, which leaves the word as it is: refused because the
// document moved on, it goes again by itself past another user's value on
// another word, as igt's glosses do (DocumentModel.resendsByEntity). Arcs keep
// the rule by layer.
const BY_ENTITY = new Set(['updateAnnotation', 'deleteFeature']);

const namesStandIn = (arg) => {
  if (isVirtualWordId(arg)) return true;
  if (Array.isArray(arg)) return arg.some(namesStandIn);
  return Boolean(arg && typeof arg === 'object' && isVirtualWordId(arg.id));
};

ConlluDocument.WRITES = UD_WRITES;
ConlluDocument.wrapWrites();
