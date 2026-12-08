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
import { t, msg } from '@ui/lib/i18n.js';
import { linkEndOn, linkLabelsOf, linkRefusal } from '../sentenceLinks.js';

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

export const sentenceLinkMutations = {
  /**
   * Link sentence `sourceId` to sentence `targetId` with `label`: "source is
   * ‹label› target". Refused (false) for a sentence linked to itself, two
   * sentences linked already in either direction, or a label not in the
   * project's list.
   */
  async linkSentences(sourceId, targetId, label) {
    const layers = linkLayers(this);
    if (!layers) return false;
    const refusal = linkRefusal(
      {
        sentenceIds: new Set((this.layerInfo.sentenceTokenLayer?.tokens || []).map((s) => s.id)),
        links: this.sentenceLinks,
        labels: linkLabelsOf(layers.links),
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
    const made = [source, target].filter((e) => e.made);
    const relationId = pendingId();
    this._applyRawPatch((next, infoNext) => {
      const ends = infoNext.sentenceLinkEnds;
      const links = infoNext.sentenceLinks;
      if (!ends || !links) return;
      if (!Array.isArray(ends.spans)) ends.spans = [];
      for (const e of made) ends.spans.push({ id: e.id, tokens: [e.sentenceId], value: null });
      if (!Array.isArray(links.relations)) links.relations = [];
      links.relations.push({ id: relationId, source: source.id, target: target.id, value: label });
    });
    return this._queueWrite(writeLabel, async () => {
      await this._client.batched(async (b) => {
        for (const e of made) {
          b.spans.create(layers.ends.id, [settledId(e.sentenceId)], null, undefined, undefined, {
            id: e.id,
          });
        }
        b.relations.create(
          layers.links.id,
          settledId(source.id),
          settledId(target.id),
          label,
          undefined,
          undefined,
          { id: relationId },
        );
      });
      this._settle(new Map([...made.map((e) => [e.id, e.id]), [relationId, relationId]]));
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
