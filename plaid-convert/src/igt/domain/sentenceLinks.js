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

import { IGT_NAMESPACE } from './igtConfig.js';
import { msg } from '../../messages.js';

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
 * The labels a project starts with, in the language the app is in when the
 * project gets its link layers (French, else English). Each reads after the
 * linked sentence and before the sentence it links to: "12 is an
 * ungrammatical form of 9". Stored data from then on, never translated.
 * i18n-ignore below: stored values.
 */
const DEFAULT_LINK_LABELS_BY_LANGUAGE = Object.freeze({
  en: Object.freeze([
    'ungrammatical form of', // i18n-ignore: a stored label
    'variant of', // i18n-ignore: a stored label
    'paraphrase of', // i18n-ignore: a stored label
    'response to', // i18n-ignore: a stored label
    'correction of', // i18n-ignore: a stored label
  ]),
  fr: Object.freeze([
    'forme agrammaticale de', // i18n-ignore: a stored label
    'variante de', // i18n-ignore: a stored label
    'paraphrase de', // i18n-ignore: a stored label
    'réponse à', // i18n-ignore: a stored label
    'correction de', // i18n-ignore: a stored label
  ]),
});

/** The English defaults, which a project gets where no app language is known (a script, the backfill). */
export const DEFAULT_LINK_LABELS = DEFAULT_LINK_LABELS_BY_LANGUAGE.en;

/**
 * The default labels for the language `lng` (a BCP 47 code), English when
 * it has none. The app passes its own language (plaid-igt's
 * domain/sentenceLinks.js).
 */
export const defaultLinkLabels = (lng = 'en') => [
  ...(DEFAULT_LINK_LABELS_BY_LANGUAGE[lng] ?? DEFAULT_LINK_LABELS),
];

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
 * or the default list in the language `lng` when the project has no links
 * layer yet (nothing is written until a maintainer's first link or first
 * change to the list).
 */
export const linkLabelsOf = (linksLayer, lng = 'en') => {
  if (!linksLayer) return defaultLinkLabels(lng);
  const stored = linksLayer.config?.[IGT_NAMESPACE]?.[LINK_LABELS_KEY];
  return Array.isArray(stored) ? stored.filter((l) => typeof l === 'string') : [];
};

// ---- the layers' ids ------------------------------------------------------
//
// The two layers of a sentence layer always get the same two ids, derived
// from its id, wherever they are made (setup, a maintainer's first link, the
// Settings list, the backfill script). A second making of them, from a page
// opened before the first or a second maintainer at the same moment, is then
// refused by core's id claim (409 id-taken) instead of making a second pair
// whose links nothing would show. Finding the layers still goes by their
// mark, so layers made under other ids are read as before.
//
// An id is a UUIDv7 as core requires of a client's id: the 48-bit time of
// the sentence layer's own id (2020-01-02 when that id is not a v7 from 2020
// on), then version 7, the variant, and 74 bits of a hash of the sentence
// layer's id and the layer's mark. The hash is FNV-1a 64 over the UTF-8 of
// `${sentenceLayerId}:${mark}` and of the same with "#" after it, so the
// backfill script, in Python, derives the same (its test pins one).

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK64 = (1n << 64n) - 1n;
const EARLIEST_MS = 1577836800000n; // 2020-01-01
const FALLBACK_MS = 1577923200000n; // 2020-01-02

const fnv64 = (text) => {
  let h = FNV_OFFSET;
  for (const byte of new TextEncoder().encode(text)) {
    h ^= BigInt(byte);
    h = (h * FNV_PRIME) & MASK64;
  }
  return h;
};

const bytesOf = (n, count) =>
  Array.from({ length: count }, (_, i) => Number((n >> BigInt(8 * (count - 1 - i))) & 0xffn));

/** The id the layer marked `mark` ("ends" or "links") of sentence layer `sentenceLayerId` is made under. */
const derivedLinkLayerId = (sentenceLayerId, mark) => {
  const hex = String(sentenceLayerId).replace(/-/g, '').toLowerCase();
  const fromId =
    /^[0-9a-f]{32}$/.test(hex) && hex[12] === '7' ? BigInt(`0x${hex.slice(0, 12)}`) : null;
  const ms = fromId != null && fromId >= EARLIEST_MS ? fromId : FALLBACK_MS;
  const key = `${sentenceLayerId}:${mark}`;
  const h = [...bytesOf(fnv64(key), 8), ...bytesOf(fnv64(`${key}#`), 8)];
  const b = [
    ...bytesOf(ms, 6),
    0x70 | (h[0] & 0x0f),
    h[1],
    0x80 | (h[2] & 0x3f),
    ...h.slice(3, 10),
  ];
  const x = b.map((v) => v.toString(16).padStart(2, '0')).join('');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
};

/** The two layers' ids for sentence layer `sentenceLayerId`: `{endsId, linksId}`. */
export const linkLayerIds = (sentenceLayerId) => ({
  endsId: derivedLinkLayerId(sentenceLayerId, LINK_ENDS),
  linksId: derivedLinkLayerId(sentenceLayerId, LINKS),
});

/** The rules on the two layers: one end per sentence, and a label from the list. */
const linkEndsConstraints = () => [{ type: 'single-span' }];
export const linksConstraints = (labels) => [{ type: 'value-set', values: [...labels] }];

/**
 * The two layers under the sentence token layer `sentenceLayerId` as data,
 * in the shape a planned project holds them (PLAN-SHAPE.md): the ends span
 * layer with its mark and rule, and under it the links relation layer with
 * its mark, `labels` and the rule over them. Under the ids `linkLayerIds`
 * derives unless given. What setup's table makes (domain/igtSubstrate.js),
 * what a planned import makes, and what a first link queues.
 *
 * `labels` are data the caller gives: a planner reads no app language, so
 * it gets the fixed English list when given none, and a screen passes the
 * app's (`defaultLinkLabels()`). A cell added here must be added to
 * `queueSentenceLinkLayers` too, which names each cell for the fidelity
 * census.
 */
export const plannedSentenceLinkLayers = (
  sentenceLayerId,
  labels = DEFAULT_LINK_LABELS,
  { endsId, linksId } = linkLayerIds(sentenceLayerId),
) => ({
  id: endsId,
  name: LINK_ENDS_LAYER_NAME,
  config: { [IGT_NAMESPACE]: { [SENTENCE_LINKS_KEY]: LINK_ENDS } },
  constraints: { [IGT_NAMESPACE]: linkEndsConstraints() },
  relationLayers: [
    {
      id: linksId,
      name: LINKS_LAYER_NAME,
      config: { [IGT_NAMESPACE]: { [SENTENCE_LINKS_KEY]: LINKS, [LINK_LABELS_KEY]: [...labels] } },
      constraints: { [IGT_NAMESPACE]: linksConstraints(labels) },
    },
  ],
});

/**
 * Queue on batch `b` the two layers under the sentence token layer
 * `sentenceLayerId` as `plannedSentenceLinkLayers` describes them, each with
 * its mark and its rules, the links layer with `labels`. They are new and
 * empty, so no data can refuse the rules, and no failure after the batch
 * leaves them without them. Returns `{endsId, linksId}`.
 */
export const queueSentenceLinkLayers = (b, sentenceLayerId, labels = DEFAULT_LINK_LABELS, ids) => {
  const ends = plannedSentenceLinkLayers(sentenceLayerId, labels, ids);
  const [links] = ends.relationLayers;
  b.spanLayers.create(sentenceLayerId, ends.name, undefined, { id: ends.id });
  b.spanLayers.setConfig(ends.id, IGT_NAMESPACE, SENTENCE_LINKS_KEY, LINK_ENDS);
  b.spanLayers.setConstraints(ends.id, IGT_NAMESPACE, ends.constraints[IGT_NAMESPACE], undefined, {
    expected: null,
  });
  b.relationLayers.create(ends.id, links.name, undefined, { id: links.id });
  b.relationLayers.setConfig(links.id, IGT_NAMESPACE, SENTENCE_LINKS_KEY, LINKS);
  b.relationLayers.setConfig(
    links.id,
    IGT_NAMESPACE,
    LINK_LABELS_KEY,
    links.config[IGT_NAMESPACE][LINK_LABELS_KEY],
  );
  b.relationLayers.setConstraints(
    links.id,
    IGT_NAMESPACE,
    links.constraints[IGT_NAMESPACE],
    undefined,
    { expected: null },
  );
  return { endsId: ends.id, linksId: links.id };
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
