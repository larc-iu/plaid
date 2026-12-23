// Mutation mixin: morpheme operations. See IgtDocument.js for the `this`
// API (_queueWrite, _applyRawPatch, _reload, layerInfo, body, etc.).
//
// IGT morpheme model: morphemes share their parent word's begin/end (no
// sub-range; MWTs are multiple morphemes at the same extent). Order within
// the word is 1-based contiguous `precedence`. Insert/remove/reorder must
// renumber so precedence stays gap-free.
//
// Guard convention (matches the rest of src/domain/mutations): "couldn't
// resolve this id" / "no-op condition" guards do `refuse + return false`
// outside `_queueWrite` so we don't trigger a needless `_reload` for an
// invalid input. `throw` inside `_queueWrite` is reserved for unexpected
// failure paths the server is reporting.

import {
  cpSlice,
  mergeMetadata,
  metadataOps,
  createdId,
  sameStoredValue,
  FORM_PROBS_KEY,
} from '@larc-iu/plaid-client';
import { isClitic, isValidMorphType } from '../affixMarkers.js';
import { blankAsEmpty } from '../blankValue.js';
import { EQUALS_BEFORE_KEY, EQUALS_TYPE_KEY, rereadEquals, equalsOfClitic } from './equalsRule.js';
import { isZeroMorph } from '../zeroMorph.js';
import { removeTokensLocally } from '../textEdits.js';
import { entryMorphTypesOf } from '../vocabLookup.js';
import { morphemeMorphType } from '@ui/domain/morphemes.js';
import { pendingId, settledId } from '@ui/domain/pendingIds.js';
import {
  isVirtualMorphemeId,
  virtualMorphemeId,
  virtualMorphemeWordId,
} from '../virtualMorpheme.js';
import { recordMade } from '../madeMorphemes.js';
import { notSetUp } from '@ui/domain/setupGuard.js';
import { t, msg } from '@ui/lib/i18n.js';

// A person's edit of a morpheme's form carries the writer's value edit stamp
// (provenance write-contract rule 3): a verifier's new form makes a
// machine-made or contributed morpheme theirs, every provenance key gone,
// and a form left as it was confirms it. A contributor's marks it
// contributed, and their new form takes the producer's probability for it
// when it weighed one (provDetail.formProbs), and none when it did not (the
// writer's valueEditStamp). Merged into the same metadata patch; null-safe
// for a verifier's own morphemes. A new morpheme a person makes carries the
// create stamp likewise.
const formStamped = (doc, morpheme, form) => ({
  form,
  ...(doc.valueEditStamp(morpheme?.metadata, {
    changes: !sameStoredValue(morpheme?.metadata?.form ?? null, form),
    value: form,
    probsKey: FORM_PROBS_KEY,
  }) || {}),
});
const created = (doc, meta) => {
  const stamp = doc.createStamp;
  if (!stamp) return meta;
  return { ...(meta || {}), ...stamp };
};

const morphemesInWord = (morphemeTokens, word) =>
  (morphemeTokens || []).filter((m) => m.begin === word.begin && m.end === word.end);

// Resolve a morpheme id to what it names, for the "couldn't resolve this id"
// guard every morpheme mutation opens with. A real id names a token. A virtual
// one (`derive`'s morpheme for an unanalyzed word) has no token yet, so it
// names the WORD, whose morpheme the mutation makes along with its edit; one
// an earlier edit has made already names that token. Null when neither
// resolves, or when the project has no morpheme layer to write into.
const resolveMorpheme = (doc, morphemeId) => {
  const info = doc.layerInfo;
  if (!info.morphemeTokenLayer?.id || !info.primaryTextLayer?.text?.id) return null;
  const id = doc._currentMorphemeId(morphemeId);
  if (id) {
    const token = (info.morphemeTokenLayer.tokens || []).find((m) => m.id === id);
    return token ? { virtual: false, token } : null;
  }
  if (!isVirtualMorphemeId(morphemeId)) return null;
  const wordId = settledId(virtualMorphemeWordId(morphemeId));
  const word = (info.primaryTokenLayer?.tokens || []).find((tok) => tok.id === wordId);
  return word ? { virtual: true, word } : null;
};

// The server's chain order: precedence, a morpheme storing none after the
// rest (R4-1-2), then id.
const sortByPrecedence = (ms) =>
  [...ms].sort(
    (a, b) =>
      (a.precedence == null) - (b.precedence == null) ||
      (a.precedence ?? 0) - (b.precedence ?? 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

// One past the highest precedence stored among `siblings` (read in chain
// order), and a slot for each sibling storing none, numbered from there in
// the order it reads: what a writer numbering pieces beside them stores, so
// none reads out of order.
const nullSlots = (siblings) => {
  const highest = Math.max(
    0,
    ...siblings.filter((m) => m.precedence != null).map((m) => m.precedence),
  );
  const slots = siblings.filter((m) => m.precedence == null).map((m, j) => [m.id, highest + 1 + j]);
  return { next: highest + 1 + slots.length, slots };
};

// The "=" rule's changes to morphemes an edit does not otherwise write, shown
// on the layer and sent in the edit's batch: `[morpheme, change]` pairs.
const applyChanges = (layer, pairs) =>
  pairs.forEach(([m, change]) => {
    const tok = layer.tokens.find((x) => x.id === m.id);
    if (tok) tok.metadata = mergeMetadata(tok.metadata, change);
  });
const sendChanges = (b, pairs) =>
  pairs.forEach(([m, change]) => b.tokens.patchMetadata(settledId(m.id), metadataOps(change)));

// A change the "=" rule wants as a create body: its null values (a type taken
// away) have nothing to take away from on a new morpheme.
const setsOnly = (change) =>
  Object.fromEntries(Object.entries(change || {}).filter(([, v]) => v != null));

const formOf = (morpheme, body) => {
  const meta = morpheme?.metadata;
  if (meta && Object.prototype.hasOwnProperty.call(meta, 'form')) return meta.form ?? '';
  return cpSlice(body, morpheme.begin, morpheme.end);
};

export const morphemeMutations = {
  // Append a new morpheme to a word, past every morpheme it holds.
  async createMorpheme(wordTokenId, form) {
    return this.createMorphemes(wordTokenId, [form]);
  },

  // Append N morphemes to a word, in one batch. The fidelity kitchen sink
  // (e2e/fidelity/kitchenSink.mjs) segments its words with it. Precedences go from
  // one past the highest stored, after each morpheme storing none is numbered
  // there in the order it reads.
  async createMorphemes(wordTokenId, forms) {
    if (!Array.isArray(forms) || forms.length === 0) return false;
    const info = this.layerInfo;
    const morphemeLayer = info.morphemeTokenLayer;
    const textId = info.primaryTextLayer?.text?.id;
    if (!morphemeLayer?.id || !textId) {
      this.refuse(notSetUp('Morpheme layer not configured'));
      return false;
    }
    const word = (info.primaryTokenLayer?.tokens || []).find((tok) => tok.id === wordTokenId);
    if (!word) {
      this.refuse(t('Word not found'));
      return false;
    }
    const label =
      forms.length === 1 ? msg('Failed to create morpheme') : msg('Failed to create morphemes');
    if (!this._canWrite(label)) return false;
    const { next: base, slots } = nullSlots(
      sortByPrecedence(morphemesInWord(morphemeLayer.tokens, word)),
    );
    const numbered = new Map(slots);
    const rows = forms.map((form, i) => ({
      id: pendingId(),
      begin: word.begin,
      end: word.end,
      precedence: base + i,
      metadata: created(this, form ? { form } : undefined) || {},
    }));
    this._applyRawPatch((next, infoNext) => {
      (infoNext.morphemeTokenLayer?.tokens || []).forEach((m) => {
        if (numbered.has(m.id)) m.precedence = numbered.get(m.id);
      });
      this._showMorphemes(infoNext, rows);
    });
    return this._queueWrite(label, async () => {
      const ids = new Map();
      const results = await this._client.batched(async (b) => {
        slots.forEach(([id, p]) => b.tokens.update(settledId(id), undefined, undefined, p));
        rows.forEach((r) =>
          b.tokens.create(
            morphemeLayer.id,
            textId,
            r.begin,
            r.end,
            r.precedence,
            Object.keys(r.metadata).length ? r.metadata : undefined,
            undefined,
            { id: r.id },
          ),
        );
      });
      rows.forEach((r, i) => ids.set(r.id, createdId(results[slots.length + i])));
      this._settle(ids);
    });
  },

  // The morph type a stored morpheme's linked entry goes by (R2, no copy of
  // it is stored on the morpheme), null when it is linked to none or the
  // entry has none.
  _morphemeEntryType(token) {
    for (const v of Object.values(this._vocabularies || {})) {
      const link = (v.vocabLinks || []).find((l) => l.tokens?.includes(token.id));
      if (link) return entryMorphTypesOf(v.items).get(link.vocabItem?.id) ?? null;
    }
    return null;
  },

  // The morph type a stored morpheme goes by: its linked entry's, else its own.
  _morphemeGoesBy(token) {
    return morphemeMorphType(token.metadata, this._morphemeEntryType(token));
  },

  // The "=" rule (R47) read over a word's chain once its pieces change:
  // `chain` is the word's morphemes after the change, in order, each
  // `{ id, metadata, made }` (`made` for a piece this change creates, which
  // is linked to nothing, its metadata holding the key of a "=" typed before
  // it). Per piece, the metadata change the rule wants, or null.
  _equalsChanges(chain) {
    return rereadEquals(
      chain.map((m) => ({
        metadata: m.metadata,
        entryType: m.made ? null : this._morphemeEntryType(m),
      })),
    );
  },

  // Split a morpheme's form into two: existing gets `leftForm`, a new one
  // with `rightForm` is inserted at the next precedence; subsequent morphemes
  // shift +1. `joiner` '=' marks the boundary as a clitic boundary (see
  // splitMorphemeMulti).
  async splitMorpheme(morphemeId, leftForm, rightForm, joiner = '-') {
    return this.splitMorphemeMulti(morphemeId, [leftForm, rightForm], { joiners: [joiner] });
  },

  // N-way generalization (paste-splitting): replace one morpheme with
  // `segments`: the existing morpheme keeps segments[0] as its form (and its
  // annotations/links), segments[1..] are inserted after it; subsequent
  // morphemes shift by segments.length - 1. The new cells show at once.
  //
  // Batch order: the target's metadata, then shift subsequents in descending
  // precedence to free the target slots, then create at the freed slots. The
  // creates MUST run AFTER the shifts: if a new (begin, end, precedence)
  // triple collides with an existing morpheme's it's a server-side 409.
  // `joiners` (optional, one per boundary, '-' | '=') marks each new boundary,
  // and the "=" rule is read again over the whole word (R47, rereadEquals):
  // it sets, moves or clears only a type "=" set, never one a person chose,
  // an import gave or the linked entry carries.
  async splitMorphemeMulti(morphemeId, segments, { joiners = [] } = {}) {
    if (!Array.isArray(segments) || segments.length < 2) {
      console.error('splitMorphemeMulti needs at least two segments', segments);
      this.refuse(t('Could not split the morpheme.'));
      return false;
    }
    const info = this.layerInfo;
    const morphemeLayer = info.morphemeTokenLayer;
    const textId = info.primaryTextLayer?.text?.id;
    if (!morphemeLayer?.id || !textId) {
      this.refuse(notSetUp('Morpheme layer not configured'));
      return false;
    }
    const resolved = resolveMorpheme(this, morphemeId);
    if (!resolved) {
      this.refuse(t('Morpheme not found'));
      return false;
    }
    const label = msg('Failed to split morpheme');
    if (!this._canWrite(label)) return false;

    // Splitting a word nobody has analyzed makes the morpheme being split,
    // carrying its first piece, in the same send.
    const target = resolved.virtual
      ? {
          id: pendingId(),
          begin: resolved.word.begin,
          end: resolved.word.end,
          precedence: 1,
          metadata: {},
        }
      : resolved.token;
    const [firstForm, ...restForms] = segments.map((s) => blankAsEmpty(s).normalize('NFC'));
    if (resolved.virtual) recordMade(target.id, virtualMorphemeId(resolved.word.id));
    const siblings = resolved.virtual
      ? [target]
      : sortByPrecedence(morphemesInWord(morphemeLayer.tokens, target));
    const targetIdx = siblings.findIndex((m) => m.id === target.id);
    // A target storing no precedence reads after every one that stores one
    // (R4-1-2), and so does every morpheme storing none. The pieces made here
    // are numbered, so each morpheme storing none is numbered in the same
    // batch, in the order it reads, from one past the highest stored, or the
    // first piece would read last.
    const firstNull = siblings.findIndex((m) => m.precedence == null);
    const highestStored = Math.max(
      0,
      ...siblings.filter((m) => m.precedence != null).map((m) => m.precedence),
    );
    const currentPrecedence = target.precedence ?? highestStored + 1 + (targetIdx - firstNull);
    const subsequents = siblings.filter((m) => (m.precedence ?? 0) > currentPrecedence);
    const slots = new Map(
      target.precedence == null && !resolved.virtual
        ? siblings
            .slice(firstNull)
            .map((m, j) => [
              m.id,
              highestStored + 1 + j + (firstNull + j > targetIdx ? restForms.length : 0),
            ])
        : [],
    );
    const shifted = [...subsequents].sort((a, b) => (b.precedence ?? 0) - (a.precedence ?? 0));
    // The "=" rule over the word as the split leaves it: the target, which
    // keeps the key of a "=" before it, its new pieces after it, each holding
    // the key of a "=" typed before it, and the siblings around them.
    const restKeys = restForms.map((_, i) =>
      (joiners[i] ?? '-') === '=' ? { [EQUALS_BEFORE_KEY]: true } : {},
    );
    const changes = this._equalsChanges([
      ...siblings.slice(0, targetIdx),
      { ...target, made: resolved.virtual },
      ...restKeys.map((metadata) => ({ metadata, made: true })),
      ...siblings.slice(targetIdx + 1),
    ]);
    const targetChange = changes[targetIdx] || {};
    const restChanges = changes.slice(targetIdx + 1, targetIdx + 1 + restForms.length);
    const others = siblings
      .map((m, k) => [m, changes[k < targetIdx ? k : k + restForms.length]])
      .filter(([, change], k) => k !== targetIdx && change);
    const firstMeta = resolved.virtual
      ? created(this, { form: firstForm, ...setsOnly(targetChange) })
      : { ...formStamped(this, target, firstForm), ...targetChange };
    // Every piece gets an explicit form, an empty one included. A morpheme
    // with no `form` key renders the word's text (that is how a word's single
    // default morpheme shows the word), so a right-edge split ("ngo-" with
    // nothing after the caret yet) used to show the whole word in the new
    // cell, with the caret at its start.
    const rest = restForms.map((form, i) => ({
      id: pendingId(),
      begin: target.begin,
      end: target.end,
      precedence: currentPrecedence + 1 + i,
      metadata: created(this, { form: form ?? '', ...restKeys[i], ...setsOnly(restChanges[i]) }),
    }));

    this._applyRawPatch((next, infoNext) => {
      const layer = infoNext.morphemeTokenLayer;
      if (!layer) return;
      if (!Array.isArray(layer.tokens)) layer.tokens = [];
      if (resolved.virtual) {
        layer.tokens.push({ ...target, text: textId, metadata: firstMeta });
      } else {
        const tok = layer.tokens.find((m) => m.id === target.id);
        if (tok) tok.metadata = mergeMetadata(tok.metadata, firstMeta);
        layer.tokens.forEach((m) => {
          if (slots.has(m.id)) {
            m.precedence = slots.get(m.id);
            return;
          }
          if (
            m.begin === target.begin &&
            m.end === target.end &&
            (m.precedence ?? 0) > currentPrecedence
          ) {
            m.precedence = (m.precedence ?? 0) + restForms.length;
          }
        });
      }
      rest.forEach((r) => layer.tokens.push({ ...r, text: textId }));
      applyChanges(layer, others);
    });

    // One batch, so the split lands whole or not at all. For a word nobody had
    // analyzed, the morpheme being split is made in it too: nothing else in
    // the batch points at it.
    return this._queueWrite(label, async () => {
      const ids = new Map();
      const results = await this._client.batched(async (b) => {
        if (resolved.virtual) {
          b.tokens.create(
            morphemeLayer.id,
            textId,
            target.begin,
            target.end,
            target.precedence,
            Object.keys(firstMeta || {}).length ? firstMeta : undefined,
            undefined,
            { id: target.id },
          );
        } else {
          // patch, not set: form edits must not clobber other metadata keys
          // (morphType from the FLEx import, in particular)
          b.tokens.patchMetadata(settledId(target.id), metadataOps(firstMeta));
        }
        shifted.forEach((m) => {
          b.tokens.update(
            settledId(m.id),
            undefined,
            undefined,
            (m.precedence ?? 0) + restForms.length,
          );
        });
        slots.forEach((precedence, id) => {
          b.tokens.update(settledId(id), undefined, undefined, precedence);
        });
        rest.forEach((r) => {
          b.tokens.create(
            morphemeLayer.id,
            textId,
            r.begin,
            r.end,
            r.precedence,
            r.metadata,
            undefined,
            { id: r.id },
          );
        });
        // Last, so the creates' results stay where they are read below.
        sendChanges(b, others);
      });
      // The target's patch or create, the shifts, the slots, then the creates.
      if (resolved.virtual) ids.set(target.id, createdId(results[0]));
      const offset = 1 + shifted.length + slots.size;
      rest.forEach((r, i) => ids.set(r.id, createdId(results[offset + i])));
      this._settle(ids);
    });
  },

  // Merge a morpheme into its predecessor within the same word. Returns
  // false silently when there's no previous (the caller's Backspace-at-start
  // shortcut is a no-op there, not an error). `typed` is the text in the
  // morpheme's cell, which a commit may not have stored yet: it is what is
  // merged, else the stored form.
  async mergeMorphemes(morphemeId, typed = null) {
    const info = this.layerInfo;
    const morphemeLayer = info.morphemeTokenLayer;
    // A virtual morpheme is its word's only one, so there is nothing before it
    // to merge into, the same no-op the first real morpheme of a word gets.
    if (isVirtualMorphemeId(morphemeId)) return false;
    const target = (morphemeLayer?.tokens || []).find((m) => m.id === morphemeId);
    if (!target) {
      this.refuse(t('Morpheme not found'));
      return false;
    }
    const siblings = sortByPrecedence(morphemesInWord(morphemeLayer.tokens, target));
    const idx = siblings.findIndex((m) => m.id === morphemeId);
    if (idx <= 0) return false;
    const previous = siblings[idx - 1];
    const label = msg('Failed to merge morphemes');
    if (!this._canWrite(label)) return false;

    const body = this.body;
    const previousForm = formOf(previous, body);
    const currentForm = typed ?? formOf(target, body);
    // A zero morph contributes no surface material, so merging across one
    // drops it rather than gluing the character on: Backspace at the start of
    // a cell after `dog` + `∅` gives `dog`, not `dog∅`. Merging two zeros
    // leaves one.
    const mergedForm = isZeroMorph(previousForm)
      ? currentForm
      : isZeroMorph(currentForm)
        ? previousForm
        : previousForm + currentForm;
    // A sibling storing a precedence past the target's moves down one into
    // the freed slot. One storing none is numbered past the stored ones, in
    // the order it reads, so none goes below 1 or ahead of what it follows.
    const tp = target.precedence;
    const shifts = siblings
      .filter((m) => m.id !== morphemeId && m.precedence != null && tp != null && m.precedence > tp)
      .map((m) => [m.id, m.precedence - 1]);
    const shifted = new Map(shifts);
    const { slots } = nullSlots(
      siblings
        .filter((m) => m.id !== morphemeId)
        .map((m) => (shifted.has(m.id) ? { ...m, precedence: shifted.get(m.id) } : m)),
    );
    const renumber = [...shifts, ...slots];
    const renumbered = new Map(renumber);
    // The "=" rule over the word the merge leaves (R47): a "=" between the
    // two goes with the morpheme that holds its key.
    const kept = siblings.filter((m) => m.id !== morphemeId);
    const changes = this._equalsChanges(kept);
    const patch = { ...formStamped(this, previous, mergedForm), ...(changes[idx - 1] || {}) };
    const others = kept
      .map((m, k) => [m, changes[k]])
      .filter(([m, c]) => c && m.id !== previous.id);

    const textId = info.primaryTextLayer?.text?.id;
    this._applyRawPatch((next, infoNext, vocabs) => {
      const layer = infoNext.morphemeTokenLayer;
      if (!layer || !Array.isArray(layer.tokens)) return;
      const prev = layer.tokens.find((m) => m.id === previous.id);
      if (prev) prev.metadata = mergeMetadata(prev.metadata, patch);
      // The delete takes the morpheme's annotations and links (HUNT-model M5).
      removeTokensLocally(next, textId, [morphemeId], vocabs);
      layer.tokens.forEach((m) => {
        if (renumbered.has(m.id)) m.precedence = renumbered.get(m.id);
      });
      applyChanges(layer, others);
    });

    return this._queueWrite(label, () =>
      this._client.batched(async (b) => {
        b.tokens.patchMetadata(settledId(previous.id), metadataOps(patch));
        b.tokens.delete(settledId(morphemeId));
        // Ascending, into the slot the delete freed, then past every stored.
        renumber.forEach(([id, p]) => {
          b.tokens.update(settledId(id), undefined, undefined, p);
        });
        sendChanges(b, others);
      }),
    );
  },

  // Delete a single morpheme. Refuses to delete the last morpheme of a word
  // (the data model allows wordless morphemes but the editor's contract is
  // "every word has at least one morpheme"; UI used to enforce, we enforce
  // here so the next UI doesn't have to).
  async deleteMorpheme(morphemeId) {
    const info = this.layerInfo;
    const morphemeLayer = info.morphemeTokenLayer;
    // A virtual morpheme is its word's last one, and it holds nothing to throw
    // away, the same refusal a sole real morpheme gets, for the same reason.
    if (isVirtualMorphemeId(morphemeId)) {
      this.refuse(t('Cannot delete the last morpheme of a word'));
      return false;
    }
    const target = (morphemeLayer?.tokens || []).find((m) => m.id === morphemeId);
    if (!target) {
      this.refuse(t('Morpheme not found'));
      return false;
    }
    const siblings = sortByPrecedence(morphemesInWord(morphemeLayer.tokens, target));
    if (siblings.length <= 1) {
      this.refuse(t('Cannot delete the last morpheme of a word'));
      return false;
    }
    const label = msg('Failed to delete morpheme');
    if (!this._canWrite(label)) return false;
    // A sibling storing a precedence past the target's moves down one. One
    // storing none reads last, so deleting it moves nothing.
    const tp = target.precedence;
    const shiftsDown = (m) => tp != null && m.precedence != null && m.precedence > tp;
    const subsequents = siblings.filter(shiftsDown);
    // The "=" rule over the word the delete leaves (R47).
    // A "=" before the morpheme goes with it, and one after the first
    // morpheme stands before nothing once it is gone.
    const kept = siblings.filter((m) => m.id !== morphemeId);
    const changes = this._equalsChanges(kept);
    const others = kept.map((m, k) => [m, changes[k]]).filter(([, c]) => c);

    const textId = info.primaryTextLayer?.text?.id;
    this._applyRawPatch((next, infoNext, vocabs) => {
      const layer = infoNext.morphemeTokenLayer;
      if (!layer || !Array.isArray(layer.tokens)) return;
      // The server's cascade takes what hangs off the token: its annotations,
      // their relations and its links (HUNT-model M5).
      removeTokensLocally(next, textId, [morphemeId], vocabs);
      layer.tokens.forEach((m) => {
        if (m.begin === target.begin && m.end === target.end && shiftsDown(m)) {
          m.precedence -= 1;
        }
      });
      applyChanges(layer, others);
    });

    return this._queueWrite(label, () =>
      this._client.batched(async (b) => {
        b.tokens.delete(settledId(morphemeId));
        subsequents.forEach((m) => {
          b.tokens.update(settledId(m.id), undefined, undefined, m.precedence - 1);
        });
        sendChanges(b, others);
      }),
    );
  },

  // Update a morpheme's form (single metadata patch; other keys survive).
  // Typing into an unanalyzed word's cell arrives here, and the morpheme it
  // names is created carrying the typed form: one write, not a create and a
  // patch.
  async updateMorphemeForm(morphemeId, typed) {
    // Composed, as core stores it.
    const form = blankAsEmpty(typed).normalize('NFC');
    const resolved = resolveMorpheme(this, morphemeId);
    if (!resolved) {
      this.refuse(t('Morpheme not found'));
      return false;
    }
    return this._writeMorphemeMeta(resolved, msg('Failed to update morpheme form'), (target) => ({
      patch: formStamped(this, target, form),
      created: { form },
    }));
  },

  // Set or clear (null) a morpheme's type: metadata.morphType, constrained
  // to FLEx's exact inventory (FLEX_MORPH_TYPES). Pure metadata: geometry,
  // precedence, and the stored form are untouched, so no token invariant can
  // be violated; display-side affix joints react automatically.
  async setMorphemeType(morphemeId, morphType) {
    if (!isValidMorphType(morphType)) {
      this.refuse(t('Unknown morpheme type "{type}"', { type: morphType }));
      return false;
    }
    const resolved = resolveMorpheme(this, morphemeId);
    if (!resolved) {
      this.refuse(t('Morpheme not found'));
      return false;
    }
    // Clearing the type of a morpheme that has none asks for nothing, so it
    // stays virtual rather than being written into existence empty.
    if (resolved.virtual && morphType == null) return true;
    // Clearing a clitic's type takes back the "=" that typed it, so the rule
    // types it no more: the key on this morpheme (an enclitic's "=") or on
    // the one after it (a proclitic's). Clearing any other type keeps the
    // "=", and the rule is read again over the word, so a "=" the cleared
    // type blocked types this morpheme at once (REV-CLITIC CL-9).
    const dropped = new Set();
    const unkey = { [EQUALS_BEFORE_KEY]: null };
    let changes = [];
    let siblings = [];
    if (!resolved.virtual && morphType == null) {
      siblings = sortByPrecedence(
        morphemesInWord(this.layerInfo.morphemeTokenLayer.tokens, resolved.token),
      );
      const k = siblings.findIndex((m) => m.id === resolved.token.id);
      if (isClitic(resolved.token.metadata?.morphType)) {
        const pieces = siblings.map((m) => ({ metadata: m.metadata }));
        equalsOfClitic(pieces, k).forEach((j) => dropped.add(siblings[j].id));
      }
      const after = (m) => {
        const md = { ...(m.metadata || {}) };
        if (dropped.has(m.id)) delete md[EQUALS_BEFORE_KEY];
        if (m.id === resolved.token.id) {
          delete md.morphType;
          delete md[EQUALS_TYPE_KEY];
        }
        return { ...m, metadata: md };
      };
      changes = this._equalsChanges(siblings.map(after));
    }
    const changeOf = (id) => changes[siblings.findIndex((m) => m.id === id)] || {};
    const others = [
      ...new Set([...dropped, ...siblings.filter((m, j) => changes[j]).map((m) => m.id)]),
    ]
      .filter((id) => id !== resolved.token?.id)
      .map((id) => [{ id }, { ...(dropped.has(id) ? unkey : {}), ...changeOf(id) }]);
    return this._writeMorphemeMeta(
      resolved,
      msg('Failed to set morpheme type'),
      (target) => ({
        // A cleared type is a delete op. A type chosen here is the person's, so
        // the record that "=" set the type goes with it (R47).
        patch: {
          morphType: morphType ?? null,
          ...(target?.metadata?.[EQUALS_TYPE_KEY] != null ? { [EQUALS_TYPE_KEY]: null } : {}),
          ...(target && dropped.has(target.id) ? unkey : {}),
          ...(target ? changeOf(target.id) : {}),
          ...(this.editStamp(target?.metadata) || {}),
        },
        created: { morphType },
      }),
      others,
    );
  },

  // One metadata change to one morpheme, shown at once: a patch of a real
  // token, or the creation of an unanalyzed word's morpheme carrying it.
  // `change(target)` answers `{ patch, created }`, the patch for a real token
  // (a null value deletes its key) and the metadata a new one is made with.
  // `others` are `[morpheme, change]` pairs on its siblings that go in the
  // same batch.
  _writeMorphemeMeta(resolved, label, change, others = []) {
    if (!this._canWrite(label)) return false;
    if (resolved.virtual) {
      const { creates } = this._planMorphemes(
        [virtualMorphemeId(resolved.word.id)],
        () => change(null).created,
      );
      this._applyRawPatch((next, infoNext) => this._showMorphemes(infoNext, creates));
      return this._queueWrite(label, async () => {
        const ids = new Map();
        await this._sendMorphemes(creates, ids);
        this._settle(ids);
      });
    }
    const target = resolved.token;
    const { patch } = change(target);
    this._applyRawPatch((next, infoNext) => {
      const layer = infoNext.morphemeTokenLayer;
      const m = (layer?.tokens || []).find((x) => x.id === target.id);
      if (m) m.metadata = mergeMetadata(m.metadata, patch);
      if (layer) applyChanges(layer, others);
    });
    if (!others.length) {
      return this._queueWrite(label, () =>
        this._client.tokens.patchMetadata(settledId(target.id), metadataOps(patch)),
      );
    }
    return this._queueWrite(label, () =>
      this._client.batched(async (b) => {
        b.tokens.patchMetadata(settledId(target.id), metadataOps(patch));
        sendChanges(b, others);
      }),
    );
  },
};
