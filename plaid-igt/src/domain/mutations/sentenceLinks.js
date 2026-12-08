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
import { statusOf } from '@ui/lib/errors.js';
import {
  FIRST_LINK_MAINTAINER,
  defaultLinkLabels,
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
    const made = makes ? { endsId: pendingId(), linksId: pendingId() } : null;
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
    return this._queueWrite(writeLabel, async () => {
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
        throw linkRaceError(err);
      }
      const ids = [
        ...madeEnds.map((e) => e.id),
        relationId,
        ...(made ? [made.endsId, made.linksId] : []),
      ];
      this._settle(new Map(ids.map((id) => [id, id])));
    });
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
