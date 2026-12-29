// Mutation mixin: document-level operations (baseline text, metadata, media
// upload/delete). See IgtDocument.js for the `this` API (_queueWrite,
// _applyRawPatch, _reload, layerInfo, body, etc.). Deleting a document is the
// shared Details page's.
//
// Renaming a document and copying it are NOT here: they are `rename` and
// `copyTo` on the shared DocumentModel, which every app's document inherits.

import {
  applyMetadataOps,
  applyTextOps,
  composeText,
  cpLength,
  cpSlicer,
  gapsToOps,
  isReservedMetadataKey,
  metadataOps,
  sameStoredValue,
  wasReplayed,
  FORM_PROBS_KEY,
} from '@larc-iu/plaid-client';
import { lineSentenceRanges } from '../../utils/tokenizationUtils.js';
import { notSetUp } from '@ui/domain/setupGuard.js';
import { t, msg } from '@ui/lib/i18n.js';
import { isTextChanged, isUnknownOutcome, isUnreachable, statusOf } from '@ui/lib/errors.js';
import { projectFullError } from '@ui/lib/projectRoom.js';
import { makeTextPlan, planOn, sendTextPlan, sendingPlan } from '@ui/lib/textSave.js';
import { pendingId, settledId } from '@ui/domain/pendingIds.js';
import { storedHolds } from '@ui/lib/editLog.js';
import { applyReshape } from '@ui/domain/textReshape.js';
import { getIgtLayerInfo } from '../layerInfo.js';
import { readTokenizeNewText } from '../igtConfig.js';
import { sidedOps, underKeys } from './alignment.js';
import { VAD_METADATA_KEY } from '../media/speechDetectionKey.js';
import { CHANNEL_SPEAKERS_KEY } from '../media/channelSpeakers.js';
import { sendJoinedStamps } from '../igtConstraints.js';
import { followedForms, soleForms } from '../soleMorphemeForms.js';
import { storedMediaSize } from '../media/storedMediaSize.js';

// How many morpheme forms one bulk token update writes.
const FORM_CHUNK = 500;

// Each segment's text, by its id, in `body`: what a Baseline save compares
// before and after (`_stampRetypedSegments`).
const segmentTexts = (info, body) => {
  // One slicer per body: cpSlice spreads the whole body on each call.
  const slice = cpSlicer(body);
  return new Map(
    (info.alignmentTokenLayer?.tokens || []).map((s) => [s.id, slice(s.begin, s.end)]),
  );
};

// One sentence per line of a freshly saved text. The server keeps the
// partition in step with later edits; the Tokenize tab moves the breaks.
const sentenceSeed = (tokenLayerId, text, body) =>
  lineSentenceRanges(body).map(({ begin, end }) => ({ tokenLayerId, text, begin, end }));

// `gaps` over `body`, typed in the box of `sentence` alone (Analyze's Edit
// text): text typed at its front or end where no whitespace parts it from its
// neighbour says it joins this sentence. Text deleted there and typed again
// with more is the same, since the server takes what a gap shares with the
// old text as kept. Anywhere else the place says so itself, and the gap is
// the Baseline tab's.
const typedInSentence = (gaps, sentence, body) => {
  if (!sentence) return gaps;
  const slice = cpSlicer(body);
  const glued = (at) => at > 0 && /^[^\s\u0085]{2}$/u.test(slice(at - 1, at + 1));
  return gaps.map((gap) => {
    const old = slice(gap.start, gap.end);
    if (gap.end === sentence.end && gap.value.startsWith(old) && glued(gap.end)) {
      return { ...gap, side: 'before' };
    }
    if (gap.start === sentence.begin && gap.value.endsWith(old) && glued(gap.start)) {
      return { ...gap, side: 'after' };
    }
    return gap;
  });
};

// What a save whose draft cannot be put onto the stored text is refused with.
const BASELINE_CONFLICT = msg('The same passage was changed elsewhere. Cancel and redo the edit.');

// What a Baseline save says when its edit landed and the sentences after it
// did not.
const SENTENCES_NOT_MADE = msg('The text is saved. Its sentences were not made.');
const SENTENCES_NOT_CUT = msg('The text is saved. Its sentences were not split at line breaks.');

// What a save is refused with when the server gives no digest for the text:
// an edit never goes without one.
const NO_DIGEST = msg('The saved text could not be read. Reload the page and save again.');

// The word layer a text save of `info` (layer info, getIgtLayerInfo) names
// for "Tokenize new text", whose words the server makes for the text the save
// types: none when the project has it off. The Baseline save and the Media
// tab's transcript rows send it alike, and the words come in the answer.
export const tokenizeLayerOf = (info) => {
  const wordLayer = info?.primaryTokenLayer;
  return wordLayer?.id && readTokenizeNewText(wordLayer.config) ? wordLayer.id : undefined;
};

// The vocabulary links igt keeps beside the document (`vocabs`, a patch's
// mutable copy), brought up to date from a text edit's `reshape` as the
// document's own are (applyReshape): deleted links dropped, and a link whose
// tokens changed given its new ones.
export function reshapeVocabLinks(vocabs, reshape) {
  const gone = new Set(reshape?.deleted?.vocabLinks ?? []);
  const moved = new Map((reshape?.vocabLinks ?? []).map((link) => [link.id, link.tokens]));
  if (!gone.size && !moved.size) return;
  for (const vocab of Object.values(vocabs || {})) {
    if (!Array.isArray(vocab?.vocabLinks)) continue;
    vocab.vocabLinks = vocab.vocabLinks
      .filter((link) => !gone.has(link.id))
      .map((link) =>
        Array.isArray(moved.get(link.id)) ? { ...link, tokens: moved.get(link.id) } : link,
      );
  }
}

// Each value on a word by its span's id, for what a save joins
// (`_stampJoinedValues`).
export const wordValues = (info) =>
  new Map(
    (info.spanLayers?.word || []).flatMap((l) => (l.spans || []).map((s) => [s.id, s.value])),
  );

// The one edit that turns `base` into `body`, as gaps of `base` in code
// points: the start and end the two share are kept. None when they are equal.
function wholeEdit(base, body) {
  const a = [...base];
  const b = [...body];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let back = 0;
  while (
    back < a.length - start &&
    back < b.length - start &&
    a[a.length - 1 - back] === b[b.length - 1 - back]
  ) {
    back += 1;
  }
  const value = b.slice(start, b.length - back).join('');
  return start === a.length - back && value === '' ? [] : [{ start, end: a.length - back, value }];
}

export const documentMutations = {
  // A whole body saved as the document's text, for scripts and for the
  // Baseline tab's first save. `base` is the body it was typed over.
  //
  // A text not made yet is made with its sentences, one per line, in one
  // batch, the text under an id minted here, so the sentences can name it,
  // and both are shown before it is sent. A
  // lost answer is sent again under the same keys by the queue and answered
  // from what the first one stored. `tokenize`: it also gets the words of the
  // project's "Tokenize new text" (`tokenizeLayerOf`), which the server makes.
  // The Baseline tab asks for it, scripts do not.
  //
  // A text that exists takes the body as the one edit that turns `base` into
  // it (the start and end they share kept), sent as the Baseline tab sends
  // its edits (`editBaselineText`). That edit is one stretch typed over, so
  // every word between the first change and the last goes.
  async saveBaselineText(typedBody, base = this.body, { tokenize = false } = {}) {
    const info = this.layerInfo;
    const primaryTextLayer = info.primaryTextLayer;
    if (primaryTextLayer?.text?.id) {
      return this.editBaselineText({ base, digest: null, gaps: wholeEdit(base, typedBody) });
    }
    // A new text as the server stores it, composed, so the sentences made
    // with it are measured on the text that is stored.
    const newBody = composeText(typedBody).text;
    const sentenceTokenLayer = info.sentenceTokenLayer;

    if (!primaryTextLayer) {
      this.refuse(notSetUp('No primary text layer found'));
      return false;
    }
    if (!sentenceTokenLayer?.id) {
      this.refuse(notSetUp('No sentence layer found'));
      return false;
    }

    const label = msg('Failed to save baseline text');
    if (!this._canWrite(label)) return false;
    // Minted outside the send, so a resend of it names the same rows.
    const newTextId = pendingId();
    const sentences =
      cpLength(newBody) > 0
        ? sentenceSeed(sentenceTokenLayer.id, newTextId, newBody).map((s) => ({
            id: pendingId(),
            ...s,
          }))
        : [];
    // Shown before it is sent, so a write made while it is on its way plans
    // on the text it makes and sends no second create. Over a copy that has
    // a text (this one shown again over a read) it shows nothing.
    this._applyRawPatch((next, infoNext) => {
      if (infoNext.primaryTextLayer.text) return;
      infoNext.primaryTextLayer.text = { id: newTextId, body: newBody, metadata: {} };
      infoNext.sentenceTokenLayer.tokens = sentences.map(({ id, text, begin, end }) => ({
        id,
        text,
        begin,
        end,
      }));
    });
    const tokenizeLayer = tokenize ? tokenizeLayerOf(info) : undefined;
    return this._queueWrite(label, async () => {
      await this._client.batched(async (b) => {
        this._ensureText(b, { id: newTextId, body: newBody }, { tokenizeLayer });
        if (sentences.length) b.tokens.bulkCreate(sentences);
      });
      // Made under the ids shown, which are no longer pending.
      this._settle(new Map([newTextId, ...sentences.map((s) => s.id)].map((id) => [id, id])));
      await this._reloadLanded();
    });
  },

  // One sentence per line over a text that has none (another app saved it, or
  // cleared its sentences): what a Baseline save with nothing typed writes,
  // as the Tokenize tab says to do. Shown before it is sent.
  async makeSentences() {
    const { sentenceTokenLayer, primaryTextLayer } = this.layerInfo;
    const textId = primaryTextLayer?.text?.id;
    if (!sentenceTokenLayer?.id || !textId) {
      this.refuse(notSetUp('No sentence layer found'));
      return false;
    }
    if (!this.body || sentenceTokenLayer.tokens?.length) return true;
    const label = msg('Failed to save baseline text');
    if (!this._canWrite(label)) return false;
    const sentences = sentenceSeed(sentenceTokenLayer.id, textId, this.body).map((s) => ({
      id: pendingId(),
      ...s,
    }));
    this._applyRawPatch((next, infoNext) => {
      if (infoNext.sentenceTokenLayer.tokens?.length) return;
      infoNext.sentenceTokenLayer.tokens = sentences.map(({ id, text, begin, end }) => ({
        id,
        text,
        begin,
        end,
      }));
    });
    return this._queueWrite(label, async () => {
      await this._client.tokens.bulkCreate(sentences);
      this._settle(new Map(sentences.map((s) => [s.id, s.id])));
    });
  },

  // The Baseline tab's save: the edits typed in the box, as gaps of `base`
  // (`{ start, end, value }` in code points, see plaid-ui's editLog.js), and
  // `digest`, the digest of `base` the server issued, or null when it was not
  // known. They go to the server as edits at the caret with the digest of the
  // text they apply to (texts.edit), so each stands exactly where it was
  // typed, a stretch typed over as a delete and an insert there. The answer
  // says what the edit did to the tokens, and the document is patched from
  // it instead of read again.
  //
  // When the stored body is no longer `base` (someone saved meanwhile, or the
  // server refused the digest), the gaps are moved onto the stored body with
  // `rebaseEdits` and sent with its digest. Changes to the same passage are
  // refused, with the draft left in the tab. An edit never goes without the
  // digest it applies to.
  //
  // `outcome`, when given, is told what became of a save that failed, for
  // the tab to know whether its edits are stored: `landed`, the edit is
  // stored (a step after it failed), and `conflict`, it was refused because
  // the same passage changed elsewhere. A lost answer is no outcome: the
  // queue sends the save again until it is answered, for as long as the page
  // is open.
  //
  // `sentence`, `{ id, n }`, says the edits were typed in the box of that one
  // sentence in Analyze: text typed at its very edge stays in it
  // (`typedInSentence`), and History names the sentence.
  async editBaselineText({ base, digest, gaps, sentence = null }, outcome = {}) {
    const info = this.layerInfo;
    const primaryTextLayer = info.primaryTextLayer;
    if (!primaryTextLayer) {
      this.refuse(notSetUp('No primary text layer found'));
      return false;
    }
    if (!info.sentenceTokenLayer?.id) {
      this.refuse(notSetUp('No sentence layer found'));
      return false;
    }
    // A text not made yet has no edits to send: it is created whole.
    if (!primaryTextLayer.text?.id) {
      return this.saveBaselineText(applyTextOps(base, gapsToOps(gaps)), base, { tokenize: true });
    }
    const textId = primaryTextLayer.text.id;
    // What is sent, kept here and not in the send: a send run again after its
    // answer was lost sends exactly the request that was lost, under the same
    // keys, and is answered from what it stored. `keys` is null until the
    // plan is made on the stored text (`_planBaselineEdit`), and a plan made
    // again after a refusal takes new ones.
    const plan = {
      ...makeTextPlan({ base, digest, gaps }),
      sentenceId: sentence?.id ?? null,
      seed: false,
      landed: false,
      // The document before the edit, for the steps after it
      // (`_planBaselineEdit`).
      before: null,
    };
    Object.assign(outcome, { landed: false, conflict: false });
    this._baselineSaves = (this._baselineSaves || 0) + 1;
    const send = async () => {
      Object.assign(outcome, { landed: false, conflict: false });
      try {
        await this._saveBaselineEdit(textId, plan);
      } catch (err) {
        outcome.landed = plan.landed;
        outcome.conflict =
          !plan.landed && (err?.message === t(BASELINE_CONFLICT) || isTextChanged(err));
        throw err;
      }
    };
    const saving = this._queueWrite(
      msg('Failed to save baseline text'),
      send,
      sentence ? `Edit text of sentence ${sentence.n}` : undefined, // i18n-ignore: an audit label, project data
    );
    try {
      return await saving;
    } finally {
      this._baselineSaves -= 1;
      // Told once it is over: Analyze waits for it (`savingBaseline`).
      this._emit();
    }
  },

  // The send of `editBaselineText`.
  async _saveBaselineEdit(textId, plan) {
    // The steps after the edit go by the document as stored. The edit is stored
    // whether or not it can be read, so without it they are left out.
    if ((await this._sendBaselineEdit(textId, plan)) && !(await this._reloadLanded())) return;
    const { before } = plan;
    await this._followSoleForms(before.forms);
    await this._stampRetypedSegments(before.segments);
    await this._stampJoinedValues(before.values);
    const body = this.body;
    const sentenceLayer = this.layerInfo.sentenceTokenLayer;
    const sentencesAfter = sentenceLayer?.tokens || [];
    if (cpLength(body) > 0 && sentencesAfter.length === 0) {
      // A text whose sentences were never made gets them, one per line.
      await this._afterBaselineEdit(t(SENTENCES_NOT_MADE), () =>
        this._client.tokens.bulkCreate(sentenceSeed(sentenceLayer.id, textId, body)),
      );
    } else if (
      sentencesAfter.length === 1 &&
      (before.blank || !before.sentences.has(sentencesAfter[0].id))
    ) {
      // An edit that left the text none of its sentences (it took them all,
      // or they were never made and the edit made words) leaves the one the
      // server made over the whole text, which is cut into one sentence per
      // line, as a new text's are, and so is the one sentence of a text that
      // was whitespace only. Each cut keeps the sentence on its left.
      const cuts = sentenceSeed(sentenceLayer.id, textId, body)
        .slice(1)
        .map((s) => s.begin)
        .reverse();
      if (cuts.length) {
        await this._afterBaselineEdit(t(SENTENCES_NOT_CUT), () =>
          this._client.batched(async (b) => {
            for (const at of cuts) b.tokens.split(sentencesAfter[0].id, at);
          }),
        );
      }
    }
  },

  // A write after the Baseline edit has landed, then the document read. The
  // text is stored whatever becomes of it, so a refusal is said as what was
  // not done (`message`), not as a failed save. A write the network lost goes
  // to the queue, which runs the save again: its edit is answered from what
  // it stored, and this step looks again at the sentences stored.
  async _afterBaselineEdit(message, write) {
    try {
      await write();
    } catch (err) {
      if (isUnreachable(err) || isUnknownOutcome(err)) throw err;
      console.error(message, err);
      // Said with no title: the screen's "Not changed" would contradict it.
      this.onError?.(message, null, '');
    }
    try {
      await this._reloadInSend();
    } catch (err) {
      console.error('Reading the document after the Baseline save failed:', err);
    }
  },

  // A word with one morpheme whose form spelled the whole word, respelled by
  // the edit, gets its morpheme's form respelled with it (Luke, H17), after
  // the edit and in the same operation. `before` is `soleForms` of the
  // document as it was. The new form carries the writer's value edit stamp,
  // as respellWord and Bulk Edit's Respell give it: a verifier's makes a
  // machine morpheme theirs, a contributor's marks it contributed.
  async _followSoleForms(before) {
    const writes = followedForms(before, this.layerInfo, this.body);
    if (!writes.length) return;
    const held = new Map(
      (this.layerInfo.morphemeTokenLayer?.tokens || []).map((m) => [m.id, m.metadata]),
    );
    const ops = new Map(
      writes.map(({ id, form }) => {
        const metadata = held.get(id);
        const stamp = this.valueEditStamp(metadata, {
          changes: !sameStoredValue(metadata?.form ?? null, form),
          value: form,
          probsKey: FORM_PROBS_KEY,
        });
        return [id, [{ op: 'set', path: ['form'], value: form }, ...metadataOps(stamp || {})]];
      }),
    );
    for (let i = 0; i < writes.length; i += FORM_CHUNK) {
      await this._client.tokens.bulkUpdate(
        writes.slice(i, i + FORM_CHUNK).map(({ id }) => ({ id, metadata: ops.get(id) })),
      );
    }
    this._applyRawPatch((next, infoNext) => {
      for (const m of infoNext.morphemeTokenLayer?.tokens || []) {
        if (ops.has(m.id)) m.metadata = applyMetadataOps(m.metadata || {}, ops.get(m.id));
      }
    });
  },

  // A segment whose words the edit retyped is stamped as the same edit in
  // its Media row stamps it (`segmentTextStamp`): a verifier's rewrite makes
  // a transcriber's segment theirs, a contributor's marks it contributed.
  // After the edit and in the same operation, on the page first. `before`
  // is `segmentTexts` of the document as it was. A segment the edit only
  // moved, or deleted, is not stamped.
  async _stampRetypedSegments(before) {
    if (!before?.size) return;
    const after = segmentTexts(this.layerInfo, this.body);
    const ops = new Map();
    for (const seg of this.layerInfo.alignmentTokenLayer?.tokens || []) {
      if (!before.has(seg.id) || sameStoredValue(before.get(seg.id), after.get(seg.id))) continue;
      const stamp = this.segmentTextStamp(seg.metadata);
      if (stamp) ops.set(seg.id, metadataOps(stamp));
    }
    if (!ops.size) return;
    this._applyRawPatch((next, infoNext) => {
      for (const seg of infoNext.alignmentTokenLayer?.tokens || []) {
        if (ops.has(seg.id)) seg.metadata = applyMetadataOps(seg.metadata || {}, ops.get(seg.id));
      }
    });
    const ids = [...ops.keys()];
    for (let i = 0; i < ids.length; i += FORM_CHUNK) {
      await this._client.tokens.bulkUpdate(
        ids.slice(i, i + FORM_CHUNK).map((id) => ({ id, metadata: ops.get(id) })),
      );
    }
  },

  // A value the save joined with another's, on a word it made of two, is a
  // contributor's edit of it, as after a merge on the Tokenize tab
  // (`joinedSpanStamp`). `before` is `wordValues` of the document as it was.
  // The document may have been read since with what someone else changed, so a
  // value counts as joined when it holds one whose annotation is gone.
  async _stampJoinedValues(before) {
    const stamp = this.joinedSpanStamp;
    if (!stamp || !before?.size) return;
    const now = wordValues(this.layerInfo);
    const gone = new Set([...before].filter(([id]) => !now.has(id)).map(([, v]) => String(v)));
    const joined = new Set();
    for (const [id, value] of now) {
      if (!before.has(id) || sameStoredValue(before.get(id), value)) continue;
      const parts = String(value).split(' | ');
      if (parts.some((part) => gone.has(part)) || gone.has(String(value))) joined.add(id);
    }
    if (!joined.size) return;
    this._applyRawPatch((next, infoNext) => {
      for (const layer of infoNext.spanLayers?.word || []) {
        for (const span of layer.spans || []) if (joined.has(span.id)) this.stampJoinedSpan(span);
      }
    });
    await this._client.batched(async (b) => {
      sendJoinedStamps(b, joined, stamp);
    });
  },

  // The edit half of `editBaselineText`, from inside its send. The edit names
  // the word layer of "Tokenize new text" (`tokenizeLayerOf`), and the server
  // makes the words of the text it types, which come in its answer. A text
  // with no token gets its partition in the same batch as the edit, measured
  // on the body the edit makes, when that body has nothing to compose
  // (`_planBaselineEdit`). A lost answer is sent again by the
  // queue: the plan is sent again as it was, under its keys, and answered
  // from what the first send stored. Answers whether the document is to be
  // read: a batch is not patched from its answer, and an answer to a request
  // sent before under the same keys may be the first one's, replayed, with
  // the body as it was then, and so may one the client replayed inside its
  // own resend (`wasReplayed`), and so is a document someone else wrote in
  // since the page read it (`_sendUnchecked`). `plan.landed` is set once the edit is stored.
  async _sendBaselineEdit(textId, plan) {
    // Whether the request last sent went under keys it was sent with before,
    // whether its answer was replayed from them, whether it was a batch, and
    // whether the page is behind what someone else wrote.
    let again = false;
    let behind = false;
    let replayed = false;
    let batched = false;
    const sendOnce = async () => {
      const ops = sidedOps(plan.gaps);
      again = sendingPlan(plan);
      replayed = false;
      batched = plan.seed;
      const tokenizeLayer = tokenizeLayerOf(this.layerInfo);
      await underKeys(this._client, plan.keys, async () => {
        if (batched) {
          // The tokens after it are stamped with the version from before the
          // batch, so the edit is stamped too, and checked first. The text
          // holds no token and the new body has nothing to compose, so the
          // server stores it as sent.
          const info = this.layerInfo;
          const body = applyTextOps(plan.base, ops);
          await this._client.batched(async (b) => {
            b.texts.edit(textId, ops, undefined, {
              base: plan.digest,
              versioned: true,
              tokenizeLayer,
            });
            b.tokens.bulkCreate(sentenceSeed(info.sentenceTokenLayer.id, textId, body));
          });
          plan.landed = true;
          return;
        }
        const sent = await this._sendUnchecked(() =>
          this._client.texts.edit(textId, ops, undefined, {
            base: plan.digest,
            tokenizeLayer,
          }),
        );
        const { answer } = sent;
        behind = sent.behind;
        plan.landed = true;
        this._applyRawPatch((next, infoNext, vocabs) => {
          Object.assign(next, applyReshape(next, textId, answer));
          reshapeVocabLinks(vocabs, answer?.reshape);
        });
        replayed = wasReplayed(answer);
      });
    };
    const result = await sendTextPlan({
      prepare: async () => plan.keys != null || this._planBaselineEdit(plan, this._storedText()),
      send: sendOnce,
      sentBefore: () => again,
      readStored: () => this._readStoredText(),
      holds: (stored) => storedHolds(plan.base, plan.gaps, stored.body),
      replan: async (stored) => {
        plan.keys = null;
        await this._planBaselineEdit(plan, stored);
      },
      conflict: t(BASELINE_CONFLICT),
    });
    if ('stored' in result) {
      plan.landed = true;
      return false;
    }
    return batched || again || replayed || behind;
  },

  // The body stored and its digest, from the copy on screen when it knows the
  // digest of what it shows, else null: the plan reads it (`planOn`).
  _storedText() {
    const digest = this.layerInfo.primaryTextLayer?.text?.digest ?? null;
    return digest ? { body: this.body, digest } : null;
  },

  // The document read, from inside a send, and put on screen with the edits
  // queued behind shown on top (`_reloadInSend`). Answers the body stored and
  // its digest, as read: the screen may show more on top of it.
  async _readStoredText() {
    const updated = await this._reloadInSend();
    const text = getIgtLayerInfo(updated).primaryTextLayer?.text;
    return { body: text?.body ?? '', digest: text?.digest ?? null };
  },

  // `plan` made ready on `stored` (`{ body, digest }`, or null to read it) by
  // plaid-ui's planOn, the rule ud's Text Editor plans by too: its gaps moved
  // onto the stored body (a conflict throws), its digest (a text with none
  // is read once more, then refused), and new keys. And whether the text
  // needs its first sentences in the edit's batch: only when it holds no
  // token at all and composing the new body changes nothing. Where tokens
  // are, or the words "Tokenize new text" makes, their edges decide which
  // characters the server composes, so the body it stores is known only from
  // its answer, and the sentences are seeded after it (`_saveBaselineEdit`).
  // False when the gaps change nothing.
  //
  // What the steps after the edit compare with (`plan.before`) is read here,
  // from the document the plan is made on, and again whenever it is made
  // again: what someone else changed before that is not this save's edit. A
  // send run again under the same keys keeps it, since the document read by
  // then may hold the edit.
  async _planBaselineEdit(plan, stored) {
    const ready = await planOn(plan, stored, {
      read: () => this._readStoredText(),
      keySeed: () => this._client.keySeed?.(),
      conflict: t(BASELINE_CONFLICT),
      unread: t(NO_DIGEST),
    });
    plan.gaps = typedInSentence(
      plan.gaps,
      plan.sentenceId &&
        (this.layerInfo.sentenceTokenLayer?.tokens || []).find(
          (s) => settledId(s.id) === settledId(plan.sentenceId),
        ),
      plan.base,
    );
    plan.before = {
      // The sole morphemes spelled as their word (`_followSoleForms`).
      forms: soleForms(this.layerInfo, this.body),
      segments: segmentTexts(this.layerInfo, this.body),
      values: wordValues(this.layerInfo),
      sentences: new Set((this.layerInfo.sentenceTokenLayer?.tokens || []).map((s) => s.id)),
      // A text of whitespace only (H1-3): its one sentence is cut per line as
      // a new text's is, as the Baseline tab's hint says.
      blank: !/[^\s\u0085]/u.test(this.body),
    };
    const after = applyTextOps(plan.base, gapsToOps(plan.gaps));
    plan.seed =
      cpLength(after) > 0 &&
      composeText(after).text === after &&
      (this.layerInfo.primaryTextLayer?.tokenLayers || []).every((l) => !l.tokens?.length);
    return ready;
  },

  // Edit the document's metadata with path ops that name only the keys being
  // changed, so a key another tab or a service wrote since this copy was
  // loaded survives. The local copy takes the same ops the server applies.
  // `operation` is the audit log's name for it, in English.
  async patchMetadata(ops, operation = undefined) {
    const label = msg('Failed to save metadata');
    if (!this._canWrite(label)) return false;
    if (!ops.length) return true;
    this._applyRawPatch((next) => {
      next.metadata = applyMetadataOps(next.metadata, ops);
    });
    return this._queueWrite(
      label,
      () => this._client.documents.patchMetadata(this.id, ops),
      operation,
    );
  },

  // Set top-level keys of the document's metadata, leaving the rest alone. A
  // key set to null is removed, as the client's metadataOps has it.
  async setMetadataKeys(partial, operation) {
    return this.patchMetadata(metadataOps(partial), operation);
  },

  // Combined save for the Details tab: the name, and the fields whose value
  // the form changed, in one queued write. The name is written as `rename`
  // writes it (`_planRename`): trimmed, and never blank. A field left as it
  // was is not written, so a value someone else saved to it meanwhile stays.
  async saveNameAndMetadata(name, metadataPartial) {
    const label = msg('Failed to save document');
    if (!this._canWrite(label)) return false;
    const current = this._raw?.metadata || {};
    // `plaid` and the provenance keys are Plaid's own, never a field's value.
    const ops = Object.entries(metadataPartial || {})
      .filter(([key]) => !isReservedMetadataKey(key))
      .filter(([key, value]) => (value ?? '') !== (current[key] ?? ''))
      .map(([key, value]) => ({ op: 'set', path: [key], value }));
    const nextName = this._planRename(name);
    if (!nextName && ops.length === 0) return true;
    this._applyRawPatch((next) => {
      if (nextName) next.name = nextName;
      next.metadata = applyMetadataOps(next.metadata, ops);
    });
    return this._queueWrite(label, async () => {
      if (nextName) await this._client.documents.update(this.id, nextName);
      if (ops.length) await this._client.documents.patchMetadata(this.id, ops);
    });
  },

  // `onProgress` gets `{ loaded, total }` in bytes as the file goes up, which
  // is what shows while it does; the reload that follows (the document now
  // carries its media, at an address only the server knows) is not counted.
  // `channelSpeakers`, the speaker on each channel of a mix of several files,
  // is written after the upload lands, so a failed upload leaves no list.
  // The old recording's list goes unless a new one is given. Its detected
  // cuts stay: they name their recording by its print, so another recording
  // shows none of them, and the same one uploaded again (onto an archive
  // imported without its media) has them.
  // Aborting `signal` cancels the upload: never sent again and not reported,
  // no list written, and the document read again once the queue has drained,
  // since the server may have stored the file all the same (_queueWrite).
  // A resend refused because a recording is stored may meet this upload's own
  // first send, stored with its answer lost. A stored recording of the size
  // sent is taken as that one, and the upload goes on as landed, after a read
  // for the version that send made. A first send refused so is refused,
  // whatever the size.
  async uploadMedia(file, { onProgress, channelSpeakers = null, signal } = {}) {
    if (!file) return false;
    const label = msg('Failed to upload media');
    let sends = 0;
    return this._queueWrite(
      label,
      async () => {
        sends += 1;
        // Asked before the first send only: a later one may find its own
        // first, which counts by then.
        const full =
          sends === 1 && (await projectFullError(this._client, this._projectId, file.size));
        if (full) throw full;
        try {
          const { behind } = await this._sendUnchecked(() =>
            this._client.documents.uploadMedia(this.id, file, undefined, {
              onProgress,
              signal,
            }),
          );
          if (behind) await this._reloadLanded();
        } catch (err) {
          const own =
            sends > 1 &&
            statusOf(err) === 409 &&
            err?.responseData?.['media-exists'] === true &&
            (await storedMediaSize(this._client, this.id)) === file.size;
          if (!own) throw err;
          await this._reloadInSend();
        }
        const stored = this._raw?.metadata || {};
        const ops =
          channelSpeakers || stored[CHANNEL_SPEAKERS_KEY] != null
            ? metadataOps({ [CHANNEL_SPEAKERS_KEY]: channelSpeakers })
            : [];
        if (ops.length) {
          try {
            await this._client.documents.patchMetadata(this.id, ops);
          } catch (err) {
            // A lost answer or a lock goes round again with the upload. A
            // refusal is said as what it is: the recording is uploaded.
            if (isUnknownOutcome(err) || statusOf(err) === 423) throw err;
            this._writeFailed(
              channelSpeakers ? t('Speakers per channel not saved') : t('Failed to save metadata'),
              err,
            );
          }
        }
        await this._reloadLanded();
      },
      undefined,
      { signal },
    );
  },

  // The speech-detection cuts were measured on the recording, and the channel
  // speakers name its channels, so both go with it, in the same operation.
  // The delete names the recording on screen, so one replaced by someone
  // else since is refused rather than deleted, and the refetch after the
  // refusal shows the current one.
  async deleteMedia() {
    const label = msg('Failed to delete media');
    if (!this._canWrite(label)) return false;
    const mediaVersion = mediaVersionOf(this._raw?.mediaUrl);
    const gone = Object.fromEntries(
      [VAD_METADATA_KEY, CHANNEL_SPEAKERS_KEY]
        .filter((key) => this._raw?.metadata?.[key] != null)
        .map((key) => [key, null]),
    );
    const ops = Object.keys(gone).length ? metadataOps(gone) : [];
    const show = () =>
      this._applyRawPatch((next) => {
        next.mediaUrl = null;
        if (ops.length) next.metadata = applyMetadataOps(next.metadata, ops);
      });
    show();
    return this._queueWrite(label, async () => {
      let sent;
      try {
        sent = await this._sendUnchecked(() =>
          this._client.documents.deleteMedia(this.id, undefined, { mediaVersion }),
        );
      } catch (err) {
        throw recordingReplaced(err) ?? err;
      }
      // Someone else wrote since the page was read: their work is shown. When
      // it cannot be read, the keys are left: the cuts show for no other
      // recording, and the next upload replaces the speakers.
      if (sent.behind) {
        if (!(await this._reloadLanded())) return;
        if (ops.length) show();
      }
      if (ops.length) await this._client.documents.patchMetadata(this.id, ops);
    });
  },
};

// The `?v=` of a document's media URL, which names the recording it holds.
function mediaVersionOf(mediaUrl) {
  if (!mediaUrl) return undefined;
  const query = String(mediaUrl).split('?')[1] ?? '';
  return new URLSearchParams(query).get('v') || undefined;
}

// A delete refused because the stored recording is another one, worded for
// the screen. Not a status the toast words as a conflict: the page refetches
// and shows the current recording, which is what the message says.
function recordingReplaced(err) {
  if (statusOf(err) !== 409 || !err?.responseData?.['media-changed']) return null;
  return Object.assign(new Error(t('Replaced elsewhere. Showing the current recording.')), {
    cause: err,
    mediaChanged: true,
  });
}
