// Mutation mixin: vocabulary-link operations. See IgtDocument.js for the
// `this` API (_queueWrite, _applyRawPatch, _reload, layerInfo, etc.).
//
// Vocab links live on the vocab layer (not the document), so optimistic
// patches mutate the third arg of `_applyRawPatch` (a shallow clone of
// `_vocabularies`). A token id here may be a word OR morpheme token; the
// link/create operation is identical either way.

import {
  stampInferred,
  isMachine,
  mergeMetadata,
  metadataOps,
  createdId,
  createdIds,
  entryForm,
} from '@larc-iu/plaid-client';
import { isValidMorphType } from '../affixMarkers.js';
import { pendingId, settledId } from '@ui/domain/pendingIds.js';
import { findSpanLayer, planSpan, showSpan } from './spans.js';
import { notSetUp } from '@ui/domain/setupGuard.js';
import { t, msg } from '@ui/lib/i18n.js';
import { writeLabel } from '../writeLabel.js';
import { entryMorphTypesOf, entryName } from '../vocabLookup.js';
import { EQUALS_TYPE_KEY } from './equalsRule.js';

// Not the shared CHUNK (domain/bulk.js): this writes through an ATOMIC BATCH
// rather than a bulk endpoint, and a link replacement emits 2 ops apiece
// (delete + create), so it is plaid-core's 1000-op cap that bounds it.
const REPLACE_CHUNK = 400;

// An entry made here stores its form without affix or clitic markers, and
// markers that name a type set it (entryForm).
const asEntry = (form, metadata) => {
  const read = entryForm(metadata?.morphType ?? null, form);
  const meta = metadata || {};
  return {
    form: read.form,
    metadata:
      read.morphType && read.morphType !== meta.morphType
        ? { ...meta, morphType: read.morphType }
        : meta,
  };
};

// Locate the existing single-token vocab link for `tokenId` across all
// vocabularies. By convention there is at most one.
const findPriorLink = (vocabularies, tokenId) => {
  for (const vocab of Object.values(vocabularies || {})) {
    const link = (vocab.vocabLinks || []).find(
      (l) => Array.isArray(l.tokens) && l.tokens.length === 1 && l.tokens[0] === tokenId,
    );
    if (link) return { link, vocabId: vocab.id };
  }
  return { link: null, vocabId: null };
};

// Locate any vocab link by id across all vocabularies.
const findLinkById = (vocabularies, linkId) => {
  for (const vocab of Object.values(vocabularies || {})) {
    const link = (vocab.vocabLinks || []).find((l) => l.id === linkId);
    if (link) return { link, vocabId: vocab.id };
  }
  return { link: null, vocabId: null };
};

// Locate the vocab containing the given vocab item id.
const findVocabForItem = (vocabularies, vocabItemId) => {
  for (const vocab of Object.values(vocabularies || {})) {
    const item = (vocab.items || []).find((i) => i.id === vocabItemId);
    if (item) return { vocab, item };
  }
  return { vocab: null, item: null };
};

// R2: a linked morpheme stores no type of its own and goes by its entry's.
// A link takes a stored type off the morpheme it links, in the link's batch,
// when the entry goes by a type (the stored one would be a hidden copy, as an
// Unlink leaves, Q1), or when the stored type is not the "=" rule's (R47). A
// type the "=" rule gave a morpheme linked to an untyped entry stays, with
// its record (morphTypeFromEquals), since nothing else would type it.
const isType = (tok) => typeof tok === 'string' && tok !== '';

// A new entry of `vocab` as History names it, with the number it will have
// beside the entries spelled like it (entryName).
const newEntryName = (vocab, newItem) => entryName([...(vocab?.items || []), newItem], newItem);

// The type `item` of `vocab` goes by: its own, else its headword's. An entry
// not yet in the list (one the same batch makes) goes by its own.
const entryTypeOf = (vocab, item) =>
  entryMorphTypesOf(vocab?.items || []).get(item?.id) ?? item?.metadata?.morphType ?? null;

export const vocabMutations = {
  // The stored morphemes among `tokenIds` whose type a link to an entry
  // going by `entryType` takes off: `{id, record}`, `record` when the "="
  // rule's record goes with it.
  _typedMorphemes(tokenIds, entryType) {
    const want = new Set(tokenIds);
    return (this.layerInfo.morphemeTokenLayer?.tokens || [])
      .filter((tok) => {
        const md = tok.metadata || {};
        if (!want.has(tok.id) || md.morphType == null) return false;
        return isType(entryType) || md[EQUALS_TYPE_KEY] !== md.morphType;
      })
      .map((tok) => ({ id: tok.id, record: tok.metadata[EQUALS_TYPE_KEY] != null }));
  },

  _showUntyped(info, untype) {
    if (!untype?.length) return;
    const gone = new Set(untype.map((u) => u.id));
    for (const tok of info.morphemeTokenLayer?.tokens || []) {
      if (!gone.has(tok.id)) continue;
      const { morphType: _, [EQUALS_TYPE_KEY]: __, ...rest } = tok.metadata || {};
      tok.metadata = rest;
    }
  },

  // Queue the type deletes on batch `b`, one bulk op. Last in a batch, so
  // the result places the other ops read stay where they were.
  _queueUntyped(b, untype) {
    if (!untype?.length) return;
    b.tokens.bulkUpdate(
      untype.map(({ id, record }) => ({
        id: settledId(id),
        metadata: [
          { op: 'delete', path: ['morphType'] },
          ...(record ? [{ op: 'delete', path: [EQUALS_TYPE_KEY] }] : []),
        ],
      })),
    );
  },

  // Apply auto-link proposals (the built-in rule or any proposal provider).
  // `proposals` is [{ tokenId, vocabItemId }]. Provenance write contract: a
  // token with no link gets one; a token whose only link is machine-unverified
  // is RE-linked when the proposal differs; human and human-confirmed links are
  // left untouched (and a same-item proposal is a no-op). Every new link is
  // stamped { prov: 'inferred', provSource } (NO provConfirmed — a human
  // confirms by touching it). Creates go through the uncapped bulk endpoint
  // (so an arbitrarily large first run is one tx); the rarer replacements run
  // as chunked atomic delete+create batches. Ends with one _reload(). Returns
  // the number of links written (false on failure). `detail` is the producer's
  // own provDetail (a built-in rule's model and version), `kind` and `ref` the
  // write's operation.
  async bulkLinkVocab(proposals, provSource, { detail, kind, ref } = {}) {
    let creates = []; // { tokenId, item }
    let replaces = []; // { tokenId, item, priorLinkId }
    for (const p of proposals || []) {
      const { vocab, item } = findVocabForItem(this._vocabularies, p.vocabItemId);
      if (!item) continue;
      const { link } = findPriorLink(this._vocabularies, p.tokenId);
      if (!link) {
        creates.push({ tokenId: p.tokenId, item, vocabId: vocab.id });
        continue;
      }
      // Replace only machine-unverified links, and only when the item changes.
      if (!isMachine(link.metadata)) continue;
      if (link.vocabItem?.id === item.id) continue;
      replaces.push({ tokenId: p.tokenId, item, vocabId: vocab.id, priorLinkId: link.id });
    }
    if (!creates.length && !replaces.length) return 0;
    const metadata = stampInferred(provSource, { detail });

    const send = async () => {
      // Proposals can name an unanalyzed word's morpheme, which auto-link reads
      // by the form the word gives it. Those morphemes are made in the same
      // batch as the links to them, so a refused link leaves no bare morpheme
      // behind. A proposal whose word is gone drops out rather than linking to
      // nothing. A morpheme made for a machine link is machine-made too.
      const { ids: tokenIds, creates: morphemeCreates } = this._planMorphemes(
        [...creates.map((c) => c.tokenId), ...replaces.map((r) => r.tokenId)],
        undefined,
        { stamp: metadata },
      );
      creates.forEach((c, i) => {
        c.tokenId = tokenIds[i];
      });
      replaces.forEach((r, i) => {
        r.tokenId = tokenIds[creates.length + i];
      });
      const live = (x) => Boolean(x.tokenId);
      creates = creates.filter(live);
      replaces = replaces.filter(live);
      if (creates.length) {
        // The dedicated endpoint has no per-batch op cap, so even a document
        // with thousands of unlinked tokens links in a single tx.
        await this._client.batched(async (b) => {
          const morphemes = this._queueMorphemes(b, morphemeCreates);
          b.vocabLinks.bulkCreate(
            creates.map((c) => ({
              vocabItem: c.item.id,
              tokens: [morphemes.tokenRef(c.tokenId)],
              metadata,
            })),
          );
          this._queueUntyped(
            b,
            creates.flatMap((c) =>
              this._typedMorphemes([c.tokenId], entryTypeOf(this._vocabularies[c.vocabId], c.item)),
            ),
          );
        });
      }
      // Replacements: the stale links go in one bulk delete and the new ones in
      // one bulk create, both in the same batch so a token is never left with
      // two links or none. Two ops a chunk rather than two per replacement.
      for (let i = 0; i < replaces.length; i += REPLACE_CHUNK) {
        const chunk = replaces.slice(i, i + REPLACE_CHUNK);
        await this._client.batched(async (b) => {
          b.vocabLinks.bulkDelete(chunk.map((r) => r.priorLinkId));
          b.vocabLinks.bulkCreate(
            chunk.map((r) => ({
              vocabItem: r.item.id,
              tokens: [settledId(r.tokenId)],
              metadata,
            })),
          );
          this._queueUntyped(
            b,
            chunk.flatMap((r) =>
              this._typedMorphemes([r.tokenId], entryTypeOf(this._vocabularies[r.vocabId], r.item)),
            ),
          );
        });
      }
      await this._reloadInSend();
    };
    const ok = await this._queueWrite(msg('Failed to auto-link'), send, undefined, { kind, ref });
    return ok ? creates.length + replaces.length : false;
  },

  // Confirm-on-touch for a proposed link: merge the writer's confirm stamp
  // (provConfirmed for a verifier; a contributor's vouching is itself a
  // contribution) so it renders (and queries) accordingly. No-op when there
  // is nothing for this writer to confirm. `withToken` confirms the linked
  // token's own provenance in the same write: a word's chip that shows its
  // only morpheme's link with morphemes hidden (wordLink.js) vouches for that
  // morpheme too, as an accept of the word does with morphemes shown.
  async confirmVocabLink(tokenId, { withToken = false } = {}) {
    const { link, vocabId } = findPriorLink(this._vocabularies, tokenId);
    if (!link || !vocabId) return false;
    const confirm = this.confirmStamp(link.metadata);
    const token = withToken
      ? (this.layerInfo.morphemeTokenLayer?.tokens || []).find((tok) => tok.id === tokenId)
      : null;
    const tokenConfirm =
      token && this.reviewable(token.metadata) ? this.confirmStamp(token.metadata) : null;
    if (!confirm && !tokenConfirm) return false;
    const label = msg('Failed to accept link');
    if (!this._canWrite(label)) return false;
    this._applyRawPatch((next, info, vocabs) => {
      const l = (vocabs[vocabId]?.vocabLinks || []).find((x) => x.id === link.id);
      if (l && confirm) l.metadata = mergeMetadata(l.metadata, confirm);
      const m = tokenConfirm
        ? (info.morphemeTokenLayer?.tokens || []).find((tok) => tok.id === tokenId)
        : null;
      if (m) m.metadata = mergeMetadata(m.metadata, tokenConfirm);
    });
    const send = !tokenConfirm
      ? () => this._client.vocabLinks.patchMetadata(settledId(link.id), metadataOps(confirm))
      : () =>
          this._client.batched((b) => {
            if (confirm) b.vocabLinks.patchMetadata(settledId(link.id), metadataOps(confirm));
            b.tokens.patchMetadata(settledId(tokenId), metadataOps(tokenConfirm));
          });
    return this._queueWrite(label, send, undefined, { kind: 'review' });
  },

  // Link a vocab item to a token (word or morpheme). If a prior single-token
  // link exists for this token, delete it and create the new link atomically.
  // `metadata` (optional) carries provenance for machine-produced links (see
  // the shared provenance helpers); human links from the popover pass none
  // and carry the writer's create stamp.
  async linkVocab(tokenId, vocabItemId, metadata = null) {
    const { vocab: targetVocab, item: vocabItem } = findVocabForItem(
      this._vocabularies,
      vocabItemId,
    );
    if (!targetVocab || !vocabItem) {
      this.refuse(t('Entry not found'));
      return false;
    }
    const label = writeLabel(msg('Failed to link the entry "{entry}"'), {
      entry: entryName(targetVocab.items, vocabItem),
    });
    if (!this._canWrite(label)) return false;
    // Linking an unanalyzed word's morpheme makes the morpheme too: a link
    // needs a token to point at. A word id passes through.
    const {
      ids: [targetTokenId],
      creates,
    } = this._planMorphemes([tokenId]);
    if (!targetTokenId) {
      this.refuse(t('Word or morpheme not found'));
      return false;
    }
    const relink = this._planRelink(targetTokenId, creates, targetVocab, vocabItem, metadata);
    this._applyRawPatch((next, info, vocabs) => {
      this._showMorphemes(info, creates);
      this._showRelink(info, vocabs, relink);
    });

    // One batch: the morpheme an unanalyzed word needs and the link that
    // replaces its old one land together or not at all. What it writes in
    // the document (that morpheme) is judged by entity after a refusal, as a
    // gloss is (DocumentModel.resendsByEntity).
    return this.resendsByEntity(() =>
      this._queueWrite(label, async () => {
        const ids = new Map();
        let morphemes;
        let readLink;
        const results = await this._client.batched(async (b) => {
          morphemes = this._queueMorphemes(b, creates);
          readLink = this._queueRelink(b, relink, morphemes.tokenRef);
        });
        morphemes.read(results, ids);
        readLink(results, ids);
        this._settle(ids);
      }),
    );
  },

  // A token's link replaced by one to `vocabItem`, in three parts so a write
  // that makes other changes in the same batch can use it: the plan (the
  // prior link and a pending id for the new one), the patch, and the send.
  // A linked morpheme goes by its entry's type and stores none (derive.js),
  // so the link takes off a type the morpheme stores (`untype`).
  _planRelink(tokenId, creates, vocab, vocabItem, stamp = null) {
    const { link: prior, vocabId: priorVocabId } = findPriorLink(this._vocabularies, tokenId);
    return {
      tokenId,
      prior,
      priorVocabId,
      vocabId: vocab.id,
      // The shape a document read gives a link's entry: id, layer, and form.
      item: { id: vocabItem.id, layer: vocab.id, form: vocabItem.form },
      linkId: pendingId(),
      stamp: stamp || this.createStamp,
      untype: this._typedMorphemes([tokenId], entryTypeOf(vocab, vocabItem)),
    };
  },

  _showRelink(info, vocabs, plan) {
    this._showUntyped(info, plan.untype);
    if (plan.prior && vocabs[plan.priorVocabId]) {
      vocabs[plan.priorVocabId].vocabLinks = (vocabs[plan.priorVocabId].vocabLinks || []).filter(
        (l) => l.id !== plan.prior.id,
      );
    }
    const tv = vocabs[plan.vocabId];
    if (tv) {
      if (!Array.isArray(tv.vocabLinks)) tv.vocabLinks = [];
      tv.vocabLinks.push({
        id: plan.linkId,
        tokens: [plan.tokenId],
        vocabItem: plan.item,
        ...(plan.stamp ? { metadata: plan.stamp } : {}),
      });
    }
  },

  // Queue the relink on batch `b`. Answers `read(results, ids)`, which records
  // the new link's id.
  _queueRelink(b, plan, tokenRef) {
    if (plan.prior) b.vocabLinks.delete(settledId(plan.prior.id));
    b.vocabLinks.create(
      settledId(plan.item.id),
      [tokenRef(plan.tokenId)],
      plan.stamp || undefined,
      undefined,
      { id: plan.linkId },
    );
    const at = b.ref().$ref;
    this._queueUntyped(b, plan.untype);
    return (results, ids) => ids.set(plan.linkId, createdId(results[at]));
  },

  /**
   * Set a morpheme's link and value together, a pick from the pair picker:
   * one patch and one batch, so a refusal leaves neither half.
   *
   * `field` and `value` are the picker field and its new value (no field: the
   * link alone), `metadata` the span's stamp (an adoption on an empty field,
   * else null for an ordinary write, which makes a machine value the
   * writer's own when it changes it).
   * `itemId` is the entry the row names, undefined to leave the link as it
   * is, `linkStamp` the new link's stamp (null: the writer's own). `fill`
   * holds other fields the pick sets, `[{ field, value, metadata }]`.
   *
   * A half the pick names and leaves as it is gets the writer's confirm stamp
   * when there is something for them to confirm: the pick is a person saying
   * "this sense with this value". `confirmValue` false: the row showed no
   * value of its own, so the value is not confirmed. A link the row does not
   * name is left alone. `adopted` records the write as a guess adoption.
   * `prob` is the picked alternative's probability, which becomes the
   * value's provProb.
   */
  async setMorphemePair(
    morphId,
    {
      field = null,
      value = '',
      metadata = null,
      itemId,
      linkStamp = null,
      fill = [],
      confirmValue = true,
      adopted = false,
      prob = null,
    },
  ) {
    const fields = [...(field ? [{ field, value, metadata, prob, main: true }] : []), ...fill];
    const layers = fields.map((f) => findSpanLayer(this, 'morpheme', f.field));
    const missing = fields.find((f, i) => !layers[i]);
    if (missing) {
      this.refuse(notSetUp(`Annotation layer "${missing.field}" not found`));
      return false;
    }
    let target = null;
    if (itemId != null) {
      target = findVocabForItem(this._vocabularies, itemId);
      if (!target.item) {
        this.refuse(t('Entry not found'));
        return false;
      }
    }
    const stored = field
      ? (layers[0].spans || []).find(
          (s) => Array.isArray(s.tokens) && s.tokens.includes(this._currentMorphemeId(morphId)),
        )
      : null;
    const label =
      field && value && (stored?.value ?? '') !== value
        ? writeLabel(msg('Failed to update {field}'), { field })
        : target
          ? writeLabel(msg('Failed to link the entry "{entry}"'), {
              entry: entryName(target.vocab.items, target.item),
            })
          : msg('Failed to link the entry');
    if (!this._canWrite(label)) return false;
    const {
      ids: [id],
      creates,
    } = this._planMorphemes([morphId]);
    if (!id) {
      this.refuse(t('Morpheme not found'));
      return false;
    }

    // The values: each written, or confirmed when it stays.
    const spanPlans = [];
    fields.forEach((f, i) => {
      if ((f.value ?? '') === '') return; // a pick never clears a value
      const plan = planSpan(this, layers[i], id, f.value, f.metadata ?? null, f.prob ?? null);
      if (plan) {
        spanPlans.push({ layerId: layers[i].id, plan });
        return;
      }
      if (!f.main || !confirmValue) return;
      const span = (layers[i].spans || []).find(
        (s) => Array.isArray(s.tokens) && s.tokens.includes(id),
      );
      const confirm = span ? this.confirmStamp(span.metadata) : null;
      if (confirm) {
        spanPlans.push({
          layerId: layers[i].id,
          plan: {
            kind: 'confirm',
            span,
            fragment: confirm,
            merged: mergeMetadata(span.metadata, confirm),
          },
        });
      }
    });

    // The link: replaced, or confirmed when the row names the one there.
    const { link: prior, vocabId: priorVocabId } = findPriorLink(this._vocabularies, id);
    const relink =
      target && prior?.vocabItem?.id !== itemId
        ? this._planRelink(id, creates, target.vocab, target.item, linkStamp)
        : null;
    const linkConfirm = target && !relink && prior ? this.confirmStamp(prior.metadata) : null;
    if (!spanPlans.length && !relink && !linkConfirm) return true;

    this._applyRawPatch((next, info, vocabs) => {
      this._showMorphemes(info, creates);
      for (const { layerId, plan } of spanPlans) {
        if (plan.kind === 'confirm') {
          const layer = (info.spanLayers?.morpheme || []).find((sl) => sl.id === layerId);
          const s = layer?.spans?.find((x) => x.id === plan.span.id);
          if (s) s.metadata = plan.merged;
        } else {
          showSpan(info, 'morpheme', layerId, plan);
        }
      }
      if (relink) this._showRelink(info, vocabs, relink);
      else if (linkConfirm) {
        const l = (vocabs[priorVocabId]?.vocabLinks || []).find((x) => x.id === prior.id);
        if (l) l.metadata = mergeMetadata(l.metadata, linkConfirm);
      }
    });

    // As linkVocab's: values and a link on a token that leave it as it is.
    return this.resendsByEntity(() =>
      this._queueWrite(
        label,
        async () => {
          const ids = new Map();
          let morphemes;
          const made = [];
          let readLink = null;
          const results = await this._client.batched(async (b) => {
            morphemes = this._queueMorphemes(b, creates);
            const token = morphemes.tokenRef(id);
            for (const { layerId, plan } of spanPlans) {
              if (plan.kind === 'create') {
                b.spans.create(layerId, [token], plan.value, plan.stamp || undefined, undefined, {
                  id: plan.id,
                });
                made.push([plan.id, b.ref().$ref]);
              } else if (plan.kind === 'update') {
                const spanId = settledId(plan.span.id);
                b.spans.update(spanId, plan.value);
                if (plan.fragment) b.spans.patchMetadata(spanId, metadataOps(plan.fragment));
              } else if (plan.kind === 'confirm') {
                b.spans.patchMetadata(settledId(plan.span.id), metadataOps(plan.fragment));
              }
            }
            if (relink) readLink = this._queueRelink(b, relink, morphemes.tokenRef);
            else if (linkConfirm) {
              b.vocabLinks.patchMetadata(settledId(prior.id), metadataOps(linkConfirm));
            }
          });
          morphemes.read(results, ids);
          for (const [pending, at] of made) ids.set(pending, createdId(results[at]));
          readLink?.(results, ids);
          this._settle(ids);
        },
        undefined,
        adopted ? { kind: 'guess-adoption' } : {},
      ),
    );
  },

  // Link several tokens to one entry in one operation: "every other ‹roa›
  // in this text", from the popover. Only tokens with no link of their own
  // are taken, so nothing anyone linked is relinked. Never automatic: FLEx
  // does this on every link, which the first real user called mightily
  // annoying, so it is a row you choose.
  async linkVocabMany(tokenIds, vocabItemId) {
    const { vocab: targetVocab, item: vocabItem } = findVocabForItem(
      this._vocabularies,
      vocabItemId,
    );
    if (!targetVocab || !vocabItem) {
      this.refuse(t('Entry not found'));
      return false;
    }
    const label = writeLabel(msg('Failed to link the entry "{entry}"'), {
      entry: entryName(targetVocab.items, vocabItem),
    });
    if (!this._canWrite(label)) return false;
    const plan = this._planLinkMany(tokenIds, targetVocab, vocabItem);
    if (!plan.links.length) return false;
    this._applyRawPatch((next, info, vocabs) => this._showLinkMany(info, vocabs, plan));
    // By entity after a refusal, as linkVocab's.
    return this.resendsByEntity(() =>
      this._queueWrite(label, async () => {
        const ids = new Map();
        let morphemes;
        let readLinks;
        const results = await this._client.batched(async (b) => {
          morphemes = this._queueMorphemes(b, plan.creates);
          readLinks = this._queueLinkMany(b, plan, settledId(plan.item.id), morphemes.tokenRef);
        });
        morphemes.read(results, ids);
        readLinks(results, ids);
        this._settle(ids);
      }),
    );
  },

  // Linking several tokens to one entry, in three parts so a
  // create-and-link-all can run it inside its own edit: the plan (only tokens
  // with no link of their own are taken, and unanalyzed words' morphemes are
  // planned under pending ids), the patch, and the send. `excluding` names
  // tokens the caller links itself.
  _planLinkMany(tokenIds, targetVocab, vocabItem, { excluding = [] } = {}) {
    const { ids, creates } = this._planMorphemes([...new Set(tokenIds)]);
    const skip = new Set(excluding);
    const targets = [...new Set(ids.filter(Boolean))].filter(
      (id) => !skip.has(id) && !findPriorLink(this._vocabularies, id).link,
    );
    const used = new Set(targets);
    const planned = creates.filter((c) => used.has(c.id));
    return {
      creates: planned,
      links: targets.map((token) => ({ id: pendingId(), token })),
      vocabId: targetVocab.id,
      item: vocabItem,
      stamp: this.createStamp || undefined,
      untype: this._typedMorphemes(targets, entryTypeOf(targetVocab, vocabItem)),
    };
  },

  _showLinkMany(info, vocabs, plan) {
    this._showMorphemes(info, plan.creates);
    this._showUntyped(info, plan.untype);
    const itemSnapshot = { id: plan.item.id, layer: plan.vocabId, form: plan.item.form };
    const tv = vocabs[plan.vocabId];
    if (tv) {
      if (!Array.isArray(tv.vocabLinks)) tv.vocabLinks = [];
      plan.links.forEach((l) =>
        tv.vocabLinks.push({
          id: l.id,
          tokens: [l.token],
          vocabItem: itemSnapshot,
          ...(plan.stamp ? { metadata: plan.stamp } : {}),
        }),
      );
    }
  },

  // Queue the links on batch `b`: one bulk create, one op however many tokens
  // were selected.
  // `itemRef` and `tokenRef(id)` are what the ops name the entry and a token
  // by, an id or the batch's stand-in for one an earlier op in it makes.
  // Answers `read(results, ids)`, which records the links' new ids; the
  // links come back in the order they were sent.
  _queueLinkMany(b, plan, itemRef, tokenRef) {
    if (!plan.links.length) return () => {};
    b.vocabLinks.bulkCreate(
      plan.links.map((l) => ({
        id: l.id,
        vocabItem: itemRef,
        tokens: [tokenRef(l.token)],
        ...(plan.stamp ? { metadata: plan.stamp } : {}),
      })),
    );
    const at = b.ref().$ref;
    this._queueUntyped(b, plan.untype);
    return (results, ids) => {
      const newIds = createdIds(results[at]);
      plan.links.forEach((l, i) => ids.set(l.id, newIds[i]));
    };
  },

  // Remove the single-token vocab link for `tokenId`, if any. A morpheme
  // goes by its entry's type and stores none while linked (R2), so the same
  // batch writes that type onto the morpheme the link leaves, and its affix
  // marker stays (ruling Q1).
  async unlinkVocab(tokenId) {
    const { link: priorLink, vocabId: priorVocabId } = findPriorLink(this._vocabularies, tokenId);
    if (!priorLink || !priorVocabId) return false;
    const label = msg('Failed to unlink the entry');
    if (!this._canWrite(label)) return false;
    const morpheme = (this.layerInfo.morphemeTokenLayer?.tokens || []).find(
      (tok) => tok.id === tokenId,
    );
    const keep = morpheme ? this._morphemeEntryType(morpheme) : null;
    this._applyRawPatch((next, info, vocabs) => {
      if (vocabs[priorVocabId]) {
        vocabs[priorVocabId].vocabLinks = (vocabs[priorVocabId].vocabLinks || []).filter(
          (l) => l.id !== priorLink.id,
        );
      }
      if (keep) {
        const m = (info.morphemeTokenLayer?.tokens || []).find((tok) => tok.id === tokenId);
        if (m) m.metadata = { ...(m.metadata || {}), morphType: keep };
      }
    });
    if (!keep) {
      return this._queueWrite(label, () => this._client.vocabLinks.delete(settledId(priorLink.id)));
    }
    return this._queueWrite(label, () =>
      this._client.batched((b) => {
        b.vocabLinks.delete(settledId(priorLink.id));
        b.tokens.patchMetadata(settledId(tokenId), [
          { op: 'set', path: ['morphType'], value: keep },
        ]);
      }),
    );
  },

  // Create a brand-new vocab item in `vocabId` and link it to `tokenId`,
  // replacing any prior link for that token. The item is created OUTSIDE the
  // batch so the batched delete+create can reference its id.
  // Set (or clear, null) a lexicon entry's morph type, the type every
  // morpheme linked to it, and to the senses under it that have none of their
  // own, goes by (derive.js). Linked morphemes store no copy of it.
  async setVocabItemMorphType(vocabId, itemId, morphType) {
    if (!isValidMorphType(morphType)) {
      this.refuse(t('Unknown morpheme type "{type}"', { type: morphType }));
      return false;
    }
    const vocab = this._vocabularies[vocabId];
    if (!vocab) {
      this.refuse(t('Vocabulary not found'));
      return false;
    }
    const label = msg('Failed to set entry type');
    if (!this._canWrite(label)) return false;
    const setType = (meta) => {
      const next = { ...(meta || {}) };
      if (morphType == null) delete next.morphType;
      else next.morphType = morphType;
      return next;
    };
    this._applyRawPatch((next, info, vocabs) => {
      const v = vocabs[vocabId];
      if (!v) return;
      // A new entry object in the copied list: the one there is shared with
      // the list this patch was copied from (cloneVocabs).
      if (Array.isArray(v.items)) {
        v.items = v.items.map((it) =>
          it.id === itemId ? { ...it, metadata: setType(it.metadata) } : it,
        );
      }
    });
    return this._queueWrite(label, () =>
      this._client.batched((b) =>
        b.vocabItems.patchMetadata(settledId(itemId), [
          morphType == null
            ? { op: 'delete', path: ['morphType'] }
            : { op: 'set', path: ['morphType'], value: morphType },
        ]),
      ),
    );
  },

  // ---- multi-word expressions (MWEs) -------------------------------------------
  // An MWE is one link over two or more WORD tokens (see
  // domain/mwe.js). These never touch a word's own single-token link:
  // a word keeps its entry and can sit inside any number of MWEs.

  // The member word tokens in text order, or null (with the error set) when
  // the selection is not two or more distinct words of one sentence of this
  // document.
  _mweMembers(tokenIds) {
    const ids = [...new Set(tokenIds || [])];
    const words = this.layerInfo.primaryTokenLayer?.tokens || [];
    const byId = new Map(words.map((w) => [w.id, w]));
    const members = ids.map((id) => byId.get(id)).filter(Boolean);
    if (members.length < 2 || members.length !== ids.length) {
      this.refuse(t('A multi-word expression needs two or more words'));
      return null;
    }
    const home = this.findSentenceForToken(members[0]);
    if (!home || members.some((w) => this.findSentenceForToken(w) !== home)) {
      this.refuse(t('A multi-word expression stays within one sentence'));
      return null;
    }
    return members.sort((a, b) => a.begin - b.begin).map((w) => w.id);
  },

  // Link an entry to several words at once. `metadata` carries provenance for
  // machine-made links; a human link from the popover passes none and
  // carries the writer's create stamp.
  async linkMwe(tokenIds, vocabItemId, metadata = null) {
    const { vocab, item } = findVocabForItem(this._vocabularies, vocabItemId);
    if (!vocab || !item) {
      this.refuse(t('Entry not found'));
      return false;
    }
    const tokens = this._mweMembers(tokenIds);
    if (!tokens) return false;
    const label = writeLabel(msg('Failed to link multi-word expression "{entry}"'), {
      entry: entryName(vocab.items, item),
    });
    if (!this._canWrite(label)) return false;
    const vocabId = vocab.id;
    const itemSnapshot = { id: item.id, form: item.form, metadata: item.metadata || {} };
    const stamp = metadata || this.createStamp;
    const linkId = pendingId();
    this._applyRawPatch((next, info, vocabs) => {
      const tv = vocabs[vocabId];
      if (!tv) return;
      if (!Array.isArray(tv.vocabLinks)) tv.vocabLinks = [];
      tv.vocabLinks.push({
        id: linkId,
        tokens,
        vocabItem: itemSnapshot,
        ...(stamp ? { metadata: stamp } : {}),
      });
    });
    return this._queueWrite(label, async () => {
      const result = await this._client.vocabLinks.create(
        settledId(vocabItemId),
        tokens.map(settledId),
        stamp || undefined,
        undefined,
        { id: linkId },
      );
      this._settle(new Map([[linkId, createdId(result)]]));
    });
  },

  // Create a new entry (its morph type in `metadata`, phrase or discontiguous
  // phrase) and link it to the words, in one batch: the link names the entry
  // by the batch's stand-in for its id, so a refused link leaves no entry
  // behind. `replaceLinkId` names an existing MWE link over these words to
  // retire in the same batch (the popover's "+ Create" on an already-linked
  // expression).
  async createAndLinkMwe(tokenIds, vocabId, form, metadata = {}, replaceLinkId = null) {
    ({ form, metadata } = asEntry(form, metadata));
    if (!this._vocabularies[vocabId]) {
      this.refuse(t('Vocabulary not found'));
      return false;
    }
    const tokens = this._mweMembers(tokenIds);
    if (!tokens) return false;
    const newItem = { id: pendingId(), form, metadata: metadata || {} };
    const label = writeLabel(msg('Failed to create and link multi-word expression "{entry}"'), {
      entry: newEntryName(this._vocabularies[vocabId], newItem),
    });
    if (!this._canWrite(label)) return false;
    const metadataArg = Object.keys(metadata || {}).length > 0 ? metadata : undefined;
    const stamp = this.createStamp || undefined;
    const linkId = pendingId();
    this._applyRawPatch((next, info, vocabs) => {
      if (replaceLinkId) {
        Object.values(vocabs).forEach((v) => {
          if (Array.isArray(v.vocabLinks))
            v.vocabLinks = v.vocabLinks.filter((l) => l.id !== replaceLinkId);
        });
      }
      const tv = vocabs[vocabId];
      if (!tv) return;
      if (!Array.isArray(tv.items)) tv.items = [];
      tv.items.push({ ...newItem });
      if (!Array.isArray(tv.vocabLinks)) tv.vocabLinks = [];
      tv.vocabLinks.push({
        id: linkId,
        tokens,
        vocabItem: { ...newItem },
        ...(stamp ? { metadata: stamp } : {}),
      });
    });
    return this._queueWrite(label, async () => {
      let itemAt;
      const results = await this._client.batched(async (b) => {
        b.vocabItems.create(vocabId, form, metadataArg, undefined, { id: newItem.id });
        const itemRef = b.ref();
        itemAt = itemRef.$ref;
        if (replaceLinkId) b.vocabLinks.delete(settledId(replaceLinkId));
        b.vocabLinks.create(itemRef, tokens.map(settledId), stamp, undefined, { id: linkId });
      });
      this._settle(
        new Map([
          [newItem.id, createdId(results[itemAt])],
          [linkId, createdId(results[results.length - 1])],
        ]),
      );
    });
  },

  // Point an existing MWE at a different entry: the same words, a new
  // link (delete + create in one atomic batch). A human choice, so the
  // machine provenance of the old link does not carry over; the new link
  // carries the writer's create stamp.
  async relinkMwe(linkId, vocabItemId) {
    const { link: prior, vocabId: priorVocabId } = findLinkById(this._vocabularies, linkId);
    if (!prior) return false;
    const { vocab, item } = findVocabForItem(this._vocabularies, vocabItemId);
    if (!vocab || !item) {
      this.refuse(t('Entry not found'));
      return false;
    }
    const label = writeLabel(msg('Failed to change multi-word expression to "{entry}"'), {
      entry: entryName(vocab.items, item),
    });
    if (!this._canWrite(label)) return false;
    const tokens = [...prior.tokens];
    const vocabId = vocab.id;
    const itemSnapshot = { id: item.id, form: item.form, metadata: item.metadata || {} };
    const stamp = this.createStamp || undefined;
    const newLinkId = pendingId();
    this._applyRawPatch((next, info, vocabs) => {
      if (vocabs[priorVocabId]) {
        vocabs[priorVocabId].vocabLinks = (vocabs[priorVocabId].vocabLinks || []).filter(
          (l) => l.id !== prior.id,
        );
      }
      const tv = vocabs[vocabId];
      if (!tv) return;
      if (!Array.isArray(tv.vocabLinks)) tv.vocabLinks = [];
      tv.vocabLinks.push({
        id: newLinkId,
        tokens,
        vocabItem: itemSnapshot,
        ...(stamp ? { metadata: stamp } : {}),
      });
    });
    return this._queueWrite(label, async () => {
      const results = await this._client.batched(async (b) => {
        b.vocabLinks.delete(settledId(prior.id));
        b.vocabLinks.create(settledId(vocabItemId), tokens.map(settledId), stamp, undefined, {
          id: newLinkId,
        });
      });
      this._settle(new Map([[newLinkId, createdId(results[results.length - 1])]]));
    });
  },

  // Change which words an MWE covers, keeping its entry and provenance
  // (re-covering is not vouching for the link, so a verifier's change leaves
  // a proposal a proposal; a contributor's change marks it contributed, as
  // every contributor edit does). Fewer than two words left means the MWE
  // is gone.
  async setMweMembers(linkId, tokenIds) {
    const { link: prior, vocabId } = findLinkById(this._vocabularies, linkId);
    if (!prior) return false;
    const ids = [...new Set(tokenIds || [])];
    if (ids.length < 2) return this.unlinkMwe(prior.id);
    const tokens = this._mweMembers(ids);
    if (!tokens) return false;
    const label = msg('Failed to change multi-word expression');
    if (!this._canWrite(label)) return false;
    const itemId = prior.vocabItem?.id;
    const merged = this.isContributor
      ? mergeMetadata(prior.metadata, this.editStamp(prior.metadata))
      : { ...(prior.metadata || {}) };
    const metadata = Object.keys(merged).length ? merged : null;
    const vocabItem = prior.vocabItem;
    const newLinkId = pendingId();
    this._applyRawPatch((next, info, vocabs) => {
      const tv = vocabs[vocabId];
      if (!tv) return;
      tv.vocabLinks = (tv.vocabLinks || []).filter((l) => l.id !== prior.id);
      tv.vocabLinks.push({
        id: newLinkId,
        tokens,
        vocabItem,
        ...(metadata ? { metadata } : {}),
      });
    });
    return this._queueWrite(label, async () => {
      const results = await this._client.batched(async (b) => {
        b.vocabLinks.delete(settledId(prior.id));
        b.vocabLinks.create(
          settledId(itemId),
          tokens.map(settledId),
          metadata || undefined,
          undefined,
          { id: newLinkId },
        );
      });
      this._settle(new Map([[newLinkId, createdId(results[results.length - 1])]]));
    });
  },

  async unlinkMwe(linkId) {
    const { link, vocabId } = findLinkById(this._vocabularies, linkId);
    if (!link) return false;
    const label = msg('Failed to unlink multi-word expression');
    if (!this._canWrite(label)) return false;
    this._applyRawPatch((next, info, vocabs) => {
      if (vocabs[vocabId]) {
        vocabs[vocabId].vocabLinks = (vocabs[vocabId].vocabLinks || []).filter(
          (l) => l.id !== link.id,
        );
      }
    });
    return this._queueWrite(label, () => this._client.vocabLinks.delete(settledId(link.id)));
  },

  // Confirm-on-touch for a proposed MWE link (same contract as
  // confirmVocabLink). No-op when there is nothing for this writer to confirm.
  async confirmMweLink(linkId) {
    const { link, vocabId } = findLinkById(this._vocabularies, linkId);
    const confirm = link ? this.confirmStamp(link.metadata) : null;
    if (!confirm) return false;
    const label = msg('Failed to accept multi-word expression');
    if (!this._canWrite(label)) return false;
    this._applyRawPatch((next, info, vocabs) => {
      const l = (vocabs[vocabId]?.vocabLinks || []).find((x) => x.id === link.id);
      if (l) l.metadata = mergeMetadata(l.metadata, confirm);
    });
    return this._queueWrite(
      label,
      () => this._client.vocabLinks.patchMetadata(settledId(link.id), metadataOps(confirm)),
      undefined,
      { kind: 'review' },
    );
  },

  // Apply multi-word expression proposals from the built-in rule (or any
  // provider): `proposals` is [{ tokenIds, vocabItemId }]. Only new links are
  // written, each stamped { prov: 'inferred', provSource } for a person to
  // confirm; a run that already carries an MWE over exactly those words is
  // skipped. One bulk create, then one reload. Returns the number of links
  // written (false on failure). `detail`, `kind` and `ref` as bulkLinkVocab's.
  async bulkLinkMwes(proposals, provSource, { detail, kind, ref } = {}) {
    const existing = new Set();
    Object.values(this._vocabularies || {}).forEach((v) =>
      (v.vocabLinks || []).forEach((l) => {
        if (Array.isArray(l.tokens) && l.tokens.length >= 2) existing.add(l.tokens.join('\u0000'));
      }),
    );
    const words = new Set((this.layerInfo.primaryTokenLayer?.tokens || []).map((w) => w.id));
    const creates = [];
    for (const p of proposals || []) {
      const { item } = findVocabForItem(this._vocabularies, p.vocabItemId);
      if (!item) continue;
      const ids = [...new Set(p.tokenIds || [])];
      if (ids.length < 2 || !ids.every((id) => words.has(id))) continue;
      const key = ids.join('\u0000');
      if (existing.has(key)) continue;
      existing.add(key);
      creates.push({ vocabItem: item.id, tokens: ids });
    }
    if (!creates.length) return 0;
    const metadata = stampInferred(provSource, { detail });
    const send = async () => {
      await this._client.vocabLinks.bulkCreate(creates.map((c) => ({ ...c, metadata })));
      await this._reloadInSend();
    };
    const ok = await this._queueWrite(
      msg('Failed to auto-link multi-word expressions'),
      send,
      undefined,
      { kind, ref },
    );
    return ok ? creates.length : false;
  },

  async createAndLinkVocabItem(tokenId, vocabId, form, metadata = {}, { alsoLink = [] } = {}) {
    ({ form, metadata } = asEntry(form, metadata));
    if (!this._vocabularies[vocabId]) {
      this.refuse(t('Vocabulary not found'));
      return false;
    }
    const newItem = { id: pendingId(), form, metadata: metadata || {} };
    const label = writeLabel(msg('Failed to create and link the entry "{entry}"'), {
      entry: newEntryName(this._vocabularies[vocabId], newItem),
    });
    if (!this._canWrite(label)) return false;
    // Same as linkVocab: an unanalyzed word's morpheme is made too, before
    // anything points at it.
    const {
      ids: [targetTokenId],
      creates,
    } = this._planMorphemes([tokenId]);
    if (!targetTokenId) {
      this.refuse(t('Word or morpheme not found'));
      return false;
    }
    const { link: priorLink, vocabId: priorVocabId } = findPriorLink(
      this._vocabularies,
      targetTokenId,
    );
    const metadataArg = Object.keys(metadata || {}).length > 0 ? metadata : undefined;
    const stamp = this.createStamp || undefined;
    const linkId = pendingId();
    // "Create and link every ‹roa› in this text": the others that read the
    // same and have no link, in the same operation as the create.
    const untype = this._typedMorphemes([targetTokenId], metadata?.morphType);
    const others = this._planLinkMany(
      alsoLink.filter((id) => id !== tokenId),
      { id: vocabId },
      newItem,
      { excluding: [targetTokenId] },
    );

    this._applyRawPatch((next, info, vocabs) => {
      this._showMorphemes(info, creates);
      if (priorLink && priorVocabId && vocabs[priorVocabId]) {
        vocabs[priorVocabId].vocabLinks = (vocabs[priorVocabId].vocabLinks || []).filter(
          (l) => l.id !== priorLink.id,
        );
      }
      const tv = vocabs[vocabId];
      if (tv) {
        if (!Array.isArray(tv.items)) tv.items = [];
        tv.items.push({ ...newItem });
        if (!Array.isArray(tv.vocabLinks)) tv.vocabLinks = [];
        tv.vocabLinks.push({
          id: linkId,
          tokens: [targetTokenId],
          vocabItem: { id: newItem.id, form: newItem.form, metadata: newItem.metadata },
          ...(stamp ? { metadata: stamp } : {}),
        });
      }
      this._showLinkMany(info, vocabs, others);
      this._showUntyped(info, untype);
    });

    // One batch: the morphemes unanalyzed words need, the entry, and every
    // link to it name one another by the batch's stand-ins for their ids, so
    // a refused link leaves no entry behind. By entity after a refusal, as
    // linkVocab's.
    return this.resendsByEntity(() =>
      this._queueWrite(label, async () => {
        const ids = new Map();
        let morphemes;
        let readOthers;
        let itemAt;
        let linkAt;
        const results = await this._client.batched(async (b) => {
          morphemes = this._queueMorphemes(b, [...creates, ...others.creates]);
          b.vocabItems.create(vocabId, form, metadataArg, undefined, { id: newItem.id });
          const itemRef = b.ref();
          itemAt = itemRef.$ref;
          if (priorLink) b.vocabLinks.delete(settledId(priorLink.id));
          b.vocabLinks.create(itemRef, [morphemes.tokenRef(targetTokenId)], stamp, undefined, {
            id: linkId,
          });
          linkAt = b.ref().$ref;
          readOthers = this._queueLinkMany(b, others, itemRef, morphemes.tokenRef);
          this._queueUntyped(b, untype);
        });
        morphemes.read(results, ids);
        ids.set(newItem.id, createdId(results[itemAt]));
        ids.set(linkId, createdId(results[linkAt]));
        readOthers(results, ids);
        this._settle(ids);
      }),
    );
  },
};
