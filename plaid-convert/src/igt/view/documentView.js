// The one reading of an IGT document: what a sentence, a word, a morpheme, a
// field value and a link are, worked out from data and nothing else. Every
// exporter walks the tree `documentView` makes, and the editor's
// `IgtDocument` reads through the same functions, keeping only what an
// editor adds (a client, writes, optimistic patches, conflicts, and a memo of
// the last derivation so an edit works out again only what it changed).
//
// The input is core's read shape: a document as `documents.get(id, true)`
// answers it (`raw`), the project as `projects.get` answers it, and each
// vocabulary as `vocabLayers.get(id, true)` answers it. A plan made by an
// importer is turned into that shape by `readsOfPlan` (the converter's
// planReads.js) and an app reads it from core.
//
// Pure: no client, no fetch, no clock, no randomness, and nothing kept
// between calls that changes an answer. The one memo below the functions
// (vocabLookup.js) indexes a frozen entry list once, which gives the same
// index every time.
//
// Ordering, which is part of what the exporters write:
// - `sentences` and `sortedSentences`: the sentence layer's tokens by
//   `begin`, a stable sort, so two that begin together keep the read's order
//   (core's: begin, precedence with nulls last, end, id).
// - each sentence's `tokens` (words): the word layer's tokens inside it, by
//   `begin`, a stable sort over the read's order. A token the word layer's
//   ignore rule excludes (punctuation, by default) is no word.
// - each word's `morphemes`: the morpheme tokens of the word's own extent,
//   those storing a precedence by it, then by id, then those storing none by
//   id, numbered on after the rest. A word with no morpheme on a document
//   with a morpheme layer gets its virtual morpheme (virtualMorpheme.js),
//   derived and never stored.
// - `alignmentTokens`: the time-alignment layer's tokens by `begin`, a
//   stable sort over the read's order.
// - a field value is the FIRST span of its layer over the token, in the
//   read's order of spans (core's: by id).
// - `sentenceLinks`: the links between two of the document's sentences, in
//   the read's order of relations (core's: by id).
// - `vocabularies`: the vocabularies handed in, in their order, then any the
//   document's links name that were not handed in, in the order the read
//   names them. Each carries the document's links, in read order, each once.

import { byCodePoint } from './order.js';
import { getIgtLayerInfo } from '../domain/layerInfo.js';
import { sentenceLinksOf } from '../domain/sentenceLinks.js';
import { deriveAlignmentTokens, deriveDocumentData, deriveSentences } from '../domain/derive.js';
import { readSpeakers } from '../domain/igtConfig.js';
import { readChannelSpeakers } from '../domain/media/channelSpeakers.js';
import { resolveDirection } from '../../ui/domain/textDirection.js';

/** The IGT layers of a document read, by role and scope (layerInfo.js). */
export const layerInfoOf = (raw) => getIgtLayerInfo(raw);

/**
 * The document's own record: id, name, project, version, mediaUrl, its
 * baseline text, and the metadata fields the project configures.
 */
export const documentOf = (raw, layerInfo, project) => deriveDocumentData(raw, layerInfo, project);

/** The baseline text's body, '' when the document has none. */
export const bodyOf = (layerInfo) => layerInfo.primaryTextLayer?.text?.body ?? '';

/** The document's metadata as stored, every key, configured or not. */
export const storedMetadataOf = (raw) => raw?.metadata || {};

/** The time-alignment segments, by `begin`. */
export const alignmentOf = (layerInfo) => deriveAlignmentTokens(layerInfo);

/**
 * The sentence > word > morpheme tree and its lookups (derive.js). `kept` is
 * an earlier answer for the same document, whose sentences are reused where
 * their inputs are the very same values: an editor's memo, which changes no
 * answer. The view passes none.
 */
export const sentencesOf = (raw, layerInfo, vocabularies, kept = null) =>
  deriveSentences(raw, layerInfo, vocabularies, kept);

// 'ltr' or 'rtl': what the document was set to, else what its text says,
// read as plaid-ui's DocumentModel reads it for the editor.
const textDirectionOf = (raw, body) => resolveDirection(raw?.metadata, body ?? '');

/**
 * Speaker names for the document: the project's remembered ones, every
 * speaker on an alignment segment, and the recording's channel speakers,
 * sorted, each once, blanks left out.
 */
export function speakersOf(project, alignmentTokens, storedMetadata) {
  const set = new Set(readSpeakers(project?.config));
  for (const tok of alignmentTokens) {
    const s = tok.metadata?.speaker;
    if (s) set.add(s);
  }
  for (const s of readChannelSpeakers(storedMetadata) || []) if (s) set.add(s);
  return [...set].filter((s) => typeof s === 'string' && s.trim() !== '').sort(byCodePoint);
}

/**
 * `vocabularies` (by id) with no links: a copy of each vocabulary whose
 * `vocabLinks` is empty, over the same entry list. A vocabulary read carries
 * entries and not links, and a document read carries its own links, so this
 * is what a document's links are folded into (`foldDocumentLinks`).
 */
export function withoutLinks(vocabularies) {
  const out = {};
  for (const [id, v] of Object.entries(vocabularies || {})) {
    out[id] = { ...v, vocabLinks: [] };
  }
  return out;
}

/**
 * Fold the links a document read carries (under each token layer,
 * `tokenLayers[].vocabs[].vocabLinks`) into `vocabularies`, IN PLACE, and
 * return it. A vocabulary the read names and `vocabularies` lacks is added
 * as `{id, name, items: [], vocabLinks: []}`. A link is added once, by id,
 * in the order the read lists it.
 */
export function foldDocumentLinks(raw, vocabularies) {
  const vocabs = vocabularies || {};
  const seenByVocab = new Map();
  for (const textLayer of raw?.textLayers || []) {
    for (const tokenLayer of textLayer.tokenLayers || []) {
      for (const v of tokenLayer.vocabs || []) {
        if (!v?.id) continue;
        let entry = vocabs[v.id];
        if (!entry) entry = vocabs[v.id] = { id: v.id, name: v.name, items: [], vocabLinks: [] };
        if (!Array.isArray(entry.vocabLinks)) entry.vocabLinks = [];
        let seen = seenByVocab.get(v.id);
        if (!seen) {
          seen = new Set(entry.vocabLinks.map((l) => l.id));
          seenByVocab.set(v.id, seen);
        }
        for (const link of v.vocabLinks || []) {
          if (link && link.id != null && !seen.has(link.id)) {
            seen.add(link.id);
            entry.vocabLinks.push(link);
          }
        }
      }
    }
  }
  return vocabs;
}

/**
 * The tree an exporter walks, from a document read, the project read and the
 * project's vocabularies by id (each with its entries). Neither input is
 * changed. The same inputs give an equal tree.
 *
 * `{id, name, raw, project, layerInfo, document, body, storedMetadata,
 * textDirection, sentences, sortedSentences, tokenLookup, sentenceLookup,
 * tokenPositionMaps, sentenceIndexLookup, findSentenceForToken,
 * alignmentTokens, knownSpeakers, sentenceLinks, vocabularies}`
 */
export function documentView({ raw, project = null, vocabularies = {} }) {
  const layerInfo = layerInfoOf(raw);
  const vocabs = foldDocumentLinks(raw, withoutLinks(vocabularies));
  const body = bodyOf(layerInfo);
  const bundle = sentencesOf(raw, layerInfo, vocabs);
  const alignmentTokens = alignmentOf(layerInfo);
  const storedMetadata = storedMetadataOf(raw);
  return {
    id: raw?.id,
    name: raw?.name,
    raw,
    project,
    layerInfo,
    document: documentOf(raw, layerInfo, project),
    body,
    storedMetadata,
    textDirection: textDirectionOf(raw, body),
    sentences: bundle.sentences,
    sortedSentences: bundle.sortedSentences,
    tokenLookup: bundle.tokenLookup,
    sentenceLookup: bundle.sentenceLookup,
    tokenPositionMaps: bundle.tokenPositionMaps,
    sentenceIndexLookup: bundle.sentenceIndexLookup,
    findSentenceForToken: bundle.findSentenceForToken,
    alignmentTokens,
    knownSpeakers: speakersOf(project, alignmentTokens, storedMetadata),
    // `[{id, source, target, label, metadata}]` (domain/sentenceLinks.js).
    sentenceLinks: sentenceLinksOf(layerInfo),
    vocabularies: vocabs,
  };
}
