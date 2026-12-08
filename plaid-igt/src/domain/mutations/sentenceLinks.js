// Mutation mixin: links between two sentences of the document
// (domain/sentenceLinks.js). See IgtDocument.js for the `this` API
// (_queueWrite, _applyRawPatch, _settle, layerInfo).
//
// A link is a person's: no provenance stamp, a contributor's included. Each
// action is one write in one batch, shown before the server answers. Making
// a link makes the span its sentence needs first, when the sentence has none,
// and removing a sentence's last link removes that span too.

import { pendingId, settledId } from '@ui/domain/pendingIds.js';
import { notSetUp } from '@ui/domain/setupGuard.js';
import { canManageProject } from '@ui/domain/permissions.js';
import { t, msg } from '@ui/lib/i18n.js';
import { violationsOf } from '@larc-iu/plaid-client';
import { isIdTaken, statusOf } from '@ui/lib/errors.js';
import { getIgtLayerInfo } from '../layerInfo.js';
import {
  FIRST_LINK_MAINTAINER,
  LINK_REFUSALS,
  defaultLinkLabels,
  linkLayerIds,
  linkEndOn,
  linkLabelsOf,
  linkRefusal,
  queueSentenceLinkLayers,
  sentenceLinkLayersRead,
} from '../sentenceLinks.js';

/**
 * Whether this document's reader may make a project's first link, which
 * makes the two layers: a maintainer of a project that has none yet.
 */
export const makesLinkLayers = (doc) =>
  !doc.layerInfo.sentenceLinks && canManageProject(doc.project, doc.user);

// Whether the layers are there to hold a link, else refused.
function linkLayers(doc) {
  const ends = doc.layerInfo.sentenceLinkEnds;
  const links = doc.layerInfo.sentenceLinks;
  if (!ends?.id || !links?.id) {
    doc.refuse(notSetUp('Sentence links are not set up in this project'));
    return null;
  }
  return { ends, links };
}

// What a link refused because the sentence got its end from someone else
// meanwhile says: the end layer's one-per-sentence rule, read from the
// refusal's structured violations, never from its message.
const SOMEONE_ELSE = msg('Someone else just linked this sentence. Try again.');
function linkRaceError(err) {
  const vs = violationsOf(err);
  if (!vs?.length || !vs.every((v) => v.constraint === 'single-span')) return err;
  // A notice, not a fault: the write is dropped and the page read again.
  return Object.assign(new Error(t(SOMEONE_ELSE)), {
    cause: err,
    status: statusOf(err),
    notice: true,
  });
}

export const sentenceLinkMutations = {
  /**
   * Link sentence `sourceId` to sentence `targetId` with `label`: "source is
   * ‹label› target". Refused (false) for a sentence linked to itself, two
   * sentences linked already in either direction, or a label not in the
   * project's list.
   */
  async linkSentences(sourceId, targetId, label) {
    // A project with no link layers gets them with its first link, made by a
    // maintainer in the same batch, with the default labels.
    const makes = !this.layerInfo.sentenceLinks && !!this.layerInfo.sentenceTokenLayer?.id;
    if (makes && !makesLinkLayers(this)) {
      this.refuse(t(FIRST_LINK_MAINTAINER));
      return false;
    }
    // Under the ids derived from the sentence layer's, which any other making
    // of them derives too (sentenceLinks.js linkLayerIds).
    const made = makes ? linkLayerIds(settledId(this.layerInfo.sentenceTokenLayer.id)) : null;
    // The labels in the app's language, as setup gives a new project.
    const madeLabels = made ? defaultLinkLabels() : null;
    const layers = made
      ? { ends: { id: made.endsId, spans: [] }, links: { id: made.linksId, relations: [] } }
      : linkLayers(this);
    if (!layers) return false;
    const refusal = linkRefusal(
      {
        sentenceIds: new Set((this.layerInfo.sentenceTokenLayer?.tokens || []).map((s) => s.id)),
        links: this.sentenceLinks,
        labels: made ? madeLabels : linkLabelsOf(layers.links),
      },
      sourceId,
      targetId,
      label,
    );
    if (refusal) {
      this.refuse(t(refusal));
      return false;
    }
    const writeLabel = msg('Failed to link sentences');
    if (!this._canWrite(writeLabel)) return false;
    // Each end: the sentence's span, or a new one.
    const endFor = (sentenceId) => {
      const held = linkEndOn(layers.ends, sentenceId);
      return held ? { id: held.id, made: false } : { id: pendingId(), made: true, sentenceId };
    };
    const source = endFor(sourceId);
    const target = endFor(targetId);
    const madeEnds = [source, target].filter((e) => e.made);
    const relationId = pendingId();
    const sentenceLayerId = this.layerInfo.sentenceTokenLayer.id;
    this._applyRawPatch((next, infoNext) => {
      let ends = infoNext.sentenceLinkEnds;
      let links = infoNext.sentenceLinks;
      if (made) {
        ends = sentenceLinkLayersRead(made, madeLabels);
        [links] = ends.relationLayers;
        infoNext.sentenceTokenLayer.spanLayers = [
          ...(infoNext.sentenceTokenLayer.spanLayers || []),
          ends,
        ];
      }
      if (!ends || !links) return;
      if (!Array.isArray(ends.spans)) ends.spans = [];
      for (const e of madeEnds) ends.spans.push({ id: e.id, tokens: [e.sentenceId], value: null });
      if (!Array.isArray(links.relations)) links.relations = [];
      links.relations.push({ id: relationId, source: source.id, target: target.id, value: label });
    });
    return this._queueWrite(
      writeLabel,
      async () => {
        try {
          await this._client.batched(async (b) => {
            if (made) queueSentenceLinkLayers(b, settledId(sentenceLayerId), madeLabels, made);
            for (const e of madeEnds) {
              b.spans.create(
                made ? made.endsId : layers.ends.id,
                [settledId(e.sentenceId)],
                null,
                undefined,
                undefined,
                { id: e.id },
              );
            }
            b.relations.create(
              made ? made.linksId : layers.links.id,
              settledId(source.id),
              settledId(target.id),
              label,
              undefined,
              undefined,
              { id: relationId },
            );
          });
        } catch (err) {
          // The layers were made meanwhile, from another page or by another
          // maintainer: core refused the second making by its id claim. The
          // link goes once more onto the layers that exist, as the document
          // now reads.
          if (
            !made ||
            !isIdTaken(err) ||
            ![made.endsId, made.linksId].includes(err.responseData?.id)
          ) {
            throw linkRaceError(err);
          }
          await this._linkOnStoredLayers(sourceId, targetId, label, madeEnds, relationId);
          return;
        }
        const ids = [
          ...madeEnds.map((e) => e.id),
          relationId,
          ...(made ? [made.endsId, made.linksId] : []),
        ];
        this._settle(new Map(ids.map((id) => [id, id])));
      },
      undefined,
      // A first link reads the page again once it lands: the layers may
      // have been made meanwhile, with ends this page does not know.
      made ? { reload: true } : undefined,
    );
  },

  // The link written onto the layers the server holds, read now, after a
  // first link found them made meanwhile: the end each sentence holds there,
  // else one made under the id this page showed. Once, with no retry of its
  // own. The page is read again once it lands (a first link's `reload`), so
  // what it shows follows.
  async _linkOnStoredLayers(sourceId, targetId, label, madeEnds, relationId) {
    const info = getIgtLayerInfo(await this._client.documents.get(this.id, true));
    const ends = info.sentenceLinkEnds;
    const links = info.sentenceLinks;
    if (!ends || !links) throw new Error(t('Sentence not found'));
    if (!linkLabelsOf(links).includes(label)) {
      throw Object.assign(new Error(t(LINK_REFUSALS.label)), { notice: true, status: 422 });
    }
    const pending = new Map(madeEnds.map((e) => [e.sentenceId, e.id]));
    const endOf = (sentenceId) => linkEndOn(ends, settledId(sentenceId))?.id ?? null;
    const source = endOf(sourceId);
    const target = endOf(targetId);
    try {
      await this._client.batched(async (b) => {
        for (const [sentenceId, held] of [
          [sourceId, source],
          [targetId, target],
        ]) {
          if (held) continue;
          b.spans.create(ends.id, [settledId(sentenceId)], null, undefined, undefined, {
            id: pending.get(sentenceId) ?? pendingId(),
          });
        }
        b.relations.create(
          links.id,
          source ?? pending.get(sourceId),
          target ?? pending.get(targetId),
          label,
          undefined,
          undefined,
          { id: relationId },
        );
      });
    } catch (err) {
      throw linkRaceError(err);
    }
  },

  /** Give link `linkId` the label `label`, one of the project's list. */
  async relabelSentenceLink(linkId, label) {
    const layers = linkLayers(this);
    if (!layers) return false;
    const link = this.sentenceLinks.find((l) => l.id === linkId);
    if (!link) {
      this.refuse(t('Link not found'));
      return false;
    }
    if (link.label === label) return true;
    if (!linkLabelsOf(layers.links).includes(label)) {
      this.refuse(t('This label is not in the project’s list.'));
      return false;
    }
    const writeLabel = msg('Failed to change the sentence link');
    if (!this._canWrite(writeLabel)) return false;
    this._applyRawPatch((next, infoNext) => {
      const r = (infoNext.sentenceLinks?.relations || []).find((x) => x.id === linkId);
      if (r) r.value = label;
    });
    return this._queueWrite(writeLabel, () =>
      this._client.relations.update(settledId(linkId), label),
    );
  },

  /**
   * Remove link `linkId`, and the span on each of its sentences that holds
   * no other link.
   */
  async removeSentenceLink(linkId) {
    const layers = linkLayers(this);
    if (!layers) return false;
    const relation = (layers.links.relations || []).find((r) => r.id === linkId);
    if (!relation) {
      this.refuse(t('Link not found'));
      return false;
    }
    const writeLabel = msg('Failed to remove the sentence link');
    if (!this._canWrite(writeLabel)) return false;
    const others = (layers.links.relations || []).filter((r) => r.id !== linkId);
    const spare = [...new Set([relation.source, relation.target])].filter(
      (end) => !others.some((r) => r.source === end || r.target === end),
    );
    this._applyRawPatch((next, infoNext) => {
      const links = infoNext.sentenceLinks;
      if (links?.relations) links.relations = links.relations.filter((r) => r.id !== linkId);
      const ends = infoNext.sentenceLinkEnds;
      if (ends?.spans) ends.spans = ends.spans.filter((sp) => !spare.includes(sp.id));
    });
    return this._queueWrite(writeLabel, () =>
      this._client.batched(async (b) => {
        b.relations.delete(settledId(linkId));
        if (spare.length) b.spans.bulkDelete(spare.map(settledId));
      }),
    );
  },
};
