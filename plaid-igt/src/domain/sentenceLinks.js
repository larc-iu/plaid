// Sentence links: a directed, labelled link from one sentence of a document
// to another sentence of the SAME document ("12 is an ungrammatical form of
// 9"). Pairs only, never across documents, and each sentence stays an
// ordinary sentence.
//
// Storage, with no core change. A relation joins two spans of one span
// layer, so a link needs a span on each sentence it joins:
//
//   sentence token layer (role `sentence`)
//     span layer "Sentence link ends"   config.igt.sentenceLinks = "ends"
//       one span per linked sentence, value null, rule single-span
//       relation layer "Sentence links" config.igt.sentenceLinks = "links"
//         one relation per link, value = its label, rule value-set over
//         config.igt.labels (the project's list)
//
// Both layers are found by that config key, never by name. Neither has an
// `igt.scope`, so neither is a field. Core keeps a relation inside one
// document (both spans must be in the relation's document), deletes a
// relation with either of its spans and a span with its last token, keeps a
// span on the left half of a split, and on a merge keeps the first
// sentence's span when both had one (single-span). That is what happens to a
// link when its sentences are deleted, split or merged.
//
// Relative imports only: project setup (executeSetup.js) runs this from
// plain node too.

import { uuidv7 } from '@larc-iu/plaid-client';
import { IGT_NAMESPACE } from './igtConfig.js';
import { msg } from '../../../plaid-ui/src/lib/i18n.js';

/** The config key (under `igt`) that marks the two layers. */
const SENTENCE_LINKS_KEY = 'sentenceLinks';
/** Its value on the span layer that holds a span on each linked sentence. */
const LINK_ENDS = 'ends';
/** Its value on the relation layer that holds the links. */
const LINKS = 'links';
/** The config key (under `igt`) on the relation layer that holds the label list. */
export const LINK_LABELS_KEY = 'labels';

// Stored, so English: project data stays in the language it was made in.
export const LINK_ENDS_LAYER_NAME = 'Sentence link ends'; // i18n-ignore: a layer name, stored
const LINKS_LAYER_NAME = 'Sentence links'; // i18n-ignore: a layer name, stored

/**
 * The labels a project starts with. Each reads after the linked sentence and
 * before the sentence it links to: "12 is an ungrammatical form of 9".
 * Stored as they are, so English. i18n-ignore below: stored values.
 */
export const DEFAULT_LINK_LABELS = Object.freeze([
  'ungrammatical form of', // i18n-ignore: a stored label
  'variant of', // i18n-ignore: a stored label
  'paraphrase of', // i18n-ignore: a stored label
  'response to', // i18n-ignore: a stored label
  'correction of', // i18n-ignore: a stored label
]);

const markOf = (layer) => layer?.config?.[IGT_NAMESPACE]?.[SENTENCE_LINKS_KEY];

/**
 * The span layer of link ends on `sentenceTokenLayer` and the relation layer
 * of links on it, `{ends, links}`, each null when absent. The first of each.
 */
export const findSentenceLinkLayers = (sentenceTokenLayer) => {
  const ends =
    (sentenceTokenLayer?.spanLayers || []).find((sl) => markOf(sl) === LINK_ENDS) ?? null;
  const links = (ends?.relationLayers || []).find((rl) => markOf(rl) === LINKS) ?? null;
  return { ends, links };
};

/** Whether a span layer or relation layer is one of the two sentence-link layers. */
export const isSentenceLinkLayer = (layer) => {
  const mark = markOf(layer);
  return mark === LINK_ENDS || mark === LINKS;
};

/**
 * The labels a project's links may take: the list stored on its links layer,
 * or the default list when the project has no links layer yet (nothing is
 * written until a maintainer saves the list or makes a project).
 */
export const linkLabelsOf = (linksLayer) => {
  if (!linksLayer) return [...DEFAULT_LINK_LABELS];
  const stored = linksLayer.config?.[IGT_NAMESPACE]?.[LINK_LABELS_KEY];
  return Array.isArray(stored) ? stored.filter((l) => typeof l === 'string') : [];
};

/** The rules on the two layers: one end per sentence, and a label from the list. */
const linkEndsConstraints = () => [{ type: 'single-span' }];
export const linksConstraints = (labels) => [{ type: 'value-set', values: [...labels] }];

/**
 * Queue on batch `b` the two layers under the sentence token layer
 * `sentenceLayerId`, each with its mark and its rules, the links layer with
 * `labels`. They are new and empty, so no data can refuse the rules, and no
 * failure after the batch leaves them without them. Returns `{endsId, linksId}`.
 */
export const queueSentenceLinkLayers = (
  b,
  sentenceLayerId,
  labels = DEFAULT_LINK_LABELS,
  { endsId = uuidv7(), linksId = uuidv7() } = {},
) => {
  b.spanLayers.create(sentenceLayerId, LINK_ENDS_LAYER_NAME, undefined, { id: endsId });
  b.spanLayers.setConfig(endsId, IGT_NAMESPACE, SENTENCE_LINKS_KEY, LINK_ENDS);
  b.spanLayers.setConstraints(endsId, IGT_NAMESPACE, linkEndsConstraints(), undefined, {
    expected: null,
  });
  b.relationLayers.create(endsId, LINKS_LAYER_NAME, undefined, { id: linksId });
  b.relationLayers.setConfig(linksId, IGT_NAMESPACE, SENTENCE_LINKS_KEY, LINKS);
  b.relationLayers.setConfig(linksId, IGT_NAMESPACE, LINK_LABELS_KEY, [...labels]);
  b.relationLayers.setConstraints(linksId, IGT_NAMESPACE, linksConstraints(labels), undefined, {
    expected: null,
  });
  return { endsId, linksId };
};

/**
 * The two layers as a document read holds them, empty, under `endsId` and
 * `linksId`, for a write that makes them to show them at once.
 */
export const sentenceLinkLayersRead = ({ endsId, linksId }, labels = DEFAULT_LINK_LABELS) => ({
  id: endsId,
  name: LINK_ENDS_LAYER_NAME,
  config: { [IGT_NAMESPACE]: { [SENTENCE_LINKS_KEY]: LINK_ENDS } },
  spans: [],
  relationLayers: [
    {
      id: linksId,
      name: LINKS_LAYER_NAME,
      config: { [IGT_NAMESPACE]: { [SENTENCE_LINKS_KEY]: LINKS, [LINK_LABELS_KEY]: [...labels] } },
      relations: [],
    },
  ],
});

/** What a person who may not make the layers is told when a project has none (t() where shown). */
export const FIRST_LINK_MAINTAINER = msg(
  'A project maintainer has to make the first sentence link in this project.',
);

/**
 * The links of a document, read off its layer info (`sentenceLinkEnds`,
 * `sentenceLinks`): `[{id, source, target, label, metadata}]`, `source` and
 * `target` sentence ids, in the order the server holds them. A relation
 * whose ends do not each sit on one sentence of the document is left out.
 */
export const sentenceLinksOf = (layerInfo) => {
  const ends = layerInfo?.sentenceLinkEnds;
  const links = layerInfo?.sentenceLinks;
  if (!ends || !links) return [];
  const sentences = new Set((layerInfo.sentenceTokenLayer?.tokens || []).map((s) => s.id));
  const sentenceOf = new Map();
  for (const sp of ends.spans || []) {
    const tok = sp.tokens?.length === 1 ? sp.tokens[0] : null;
    if (tok && sentences.has(tok)) sentenceOf.set(sp.id, tok);
  }
  const out = [];
  for (const r of links.relations || []) {
    const source = sentenceOf.get(r.source);
    const target = sentenceOf.get(r.target);
    if (!source || !target) continue;
    out.push({ id: r.id, source, target, label: r.value ?? '', metadata: r.metadata ?? null });
  }
  return out;
};

/** The span on sentence `sentenceId` in the link-ends layer `ends`, or null. */
export const linkEndOn = (ends, sentenceId) =>
  (ends?.spans || []).find((sp) => sp.tokens?.length === 1 && sp.tokens[0] === sentenceId) ?? null;

/** Whether two sentences are linked already, in either direction. */
export const linkedAlready = (links, a, b) =>
  (links || []).some(
    (l) => (l.source === a && l.target === b) || (l.source === b && l.target === a),
  );

// What a link the rules refuse is refused with (t() where shown).
export const LINK_REFUSALS = Object.freeze({
  self: msg('A sentence cannot be linked to itself.'),
  twice: msg('These sentences are linked already.'),
  label: msg('This label is not in the project’s list.'),
  missing: msg('Sentence not found'),
});

/**
 * Why a new link from `source` to `target` with `label` is refused, as a
 * LINK_REFUSALS message, or null when it may be made. `sentenceIds` are the
 * document's sentences, `links` its links (sentenceLinksOf), `labels` the
 * project's list. Two sentences hold at most one link, in either direction.
 */
export const linkRefusal = ({ sentenceIds, links, labels }, source, target, label) => {
  if (!sentenceIds.has(source) || !sentenceIds.has(target)) return LINK_REFUSALS.missing;
  if (source === target) return LINK_REFUSALS.self;
  if (linkedAlready(links, source, target)) return LINK_REFUSALS.twice;
  if (!labels.includes(label)) return LINK_REFUSALS.label;
  return null;
};

/**
 * How linked sentences are printed together: `sentenceIds` in document
 * order, `links` (sentenceLinksOf) between them. Returns the examples in
 * print order, each a list of sentence ids: a sentence linked to nothing is
 * an example of its own, and the sentences joined by links (a connected
 * group, chains and a sentence linked to two others included) are one
 * example. A group's first sentence is the first in document order that
 * links to nothing (a base), or its first in document order when every one
 * links to another. The others follow in document order. A group is printed
 * where its first sentence is.
 */
export const exampleGroups = (sentenceIds, links) => {
  const index = new Map(sentenceIds.map((id, i) => [id, i]));
  const parent = new Map(sentenceIds.map((id) => [id, id]));
  const find = (id) => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root);
    let at = id;
    while (parent.get(at) !== root) {
      const next = parent.get(at);
      parent.set(at, root);
      at = next;
    }
    return root;
  };
  const linksFrom = new Set();
  for (const l of links || []) {
    if (!index.has(l.source) || !index.has(l.target) || l.source === l.target) continue;
    linksFrom.add(l.source);
    const a = find(l.source);
    const b = find(l.target);
    if (a !== b)
      parent.set(index.get(a) < index.get(b) ? b : a, index.get(a) < index.get(b) ? a : b);
  }
  const members = new Map();
  for (const id of sentenceIds) {
    const root = find(id);
    if (!members.has(root)) members.set(root, []);
    members.get(root).push(id);
  }
  const firstOf = new Map();
  for (const [root, ids] of members) {
    firstOf.set(root, ids.find((id) => !linksFrom.has(id)) ?? ids[0]);
  }
  const out = [];
  for (const id of sentenceIds) {
    const root = find(id);
    if (firstOf.get(root) !== id) continue;
    const ids = members.get(root);
    out.push([id, ...ids.filter((x) => x !== id)]);
  }
  return out;
};
