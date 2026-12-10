// Moved to plaid-convert/src/igt/domain/sentenceLinks.js. A project's
// default link labels are in the language the app is in: the package reads
// no language, so here each function that falls back on them is given the
// app's.
import { language } from '../../../plaid-ui/src/lib/i18n.js';
import {
  defaultLinkLabels as defaultsIn,
  linkLabelsOf as labelsOf,
  queueSentenceLinkLayers as queueLayers,
  sentenceLinkLayersRead as layersRead,
} from '../../../plaid-convert/src/igt/domain/sentenceLinks.js';

export * from '../../../plaid-convert/src/igt/domain/sentenceLinks.js';

/** The default labels in the app's language. */
export const defaultLinkLabels = (lng = language()) => defaultsIn(lng);

/** The labels a project's links may take, the defaults in the app's language. */
export const linkLabelsOf = (linksLayer, lng = language()) => labelsOf(linksLayer, lng);

/** queueSentenceLinkLayers, the labels the defaults in the app's language unless given. */
export const queueSentenceLinkLayers = (b, sentenceLayerId, labels = defaultLinkLabels(), ids) =>
  queueLayers(b, sentenceLayerId, labels, ids);

/** sentenceLinkLayersRead, the labels the defaults in the app's language unless given. */
export const sentenceLinkLayersRead = (ids, labels = defaultLinkLabels()) =>
  layersRead(ids, labels);
