// The layers Plaid IGT sets a project up with, as data: what the setup
// executor makes one request at a time (components/projects/setup/
// executeSetup.js) and what a planned import describes for core to make in
// one (import/projectPlan.js). One table, so the two cannot disagree on a
// name, an overlap mode, a parent, a role's config or a rule.
//
// Relative imports only: setup runs from plain node too.

import { PRESERVE_ON_SPLIT_KEY, ROLE_KEY, ROLES, SPLIT_ON_SPACE_KEY } from '../../client/roles.js';
import { PROVENANCE_KEYS } from '../../client/provenance.js';
import { morphemeLayerConstraints, wordLayerConstraints } from './igtLayerRules.js';
import { plannedSentenceLinkLayers } from './sentenceLinks.js';

// The text layer's name is internal (it is matched by role, never surfaced),
// so it is also what identifies one setup made before it was tagged.
export const BASELINE_LAYER_NAME = 'Main Text'; // i18n-ignore: a layer name, stored

/**
 * The token layers of the shared substrate, in the order they are made:
 * `parent` is the role of the layer each nests in, `rules` IGT's rules for
 * it (null for none).
 */
export const SUBSTRATE_TOKEN_LAYERS = Object.freeze([
  {
    role: ROLES.SENTENCE,
    name: 'Sentences', // i18n-ignore: a layer name, stored
    overlapMode: 'partitioning',
    parent: null,
    rules: null,
  },
  {
    role: ROLES.WORD,
    name: 'Main Tokens', // i18n-ignore: a layer name, stored
    overlapMode: 'non-overlapping',
    parent: ROLES.SENTENCE,
    rules: wordLayerConstraints,
  },
  {
    role: ROLES.MORPHEME,
    name: 'Main Morphemes', // i18n-ignore: a layer name, stored
    overlapMode: 'any',
    parent: ROLES.WORD,
    rules: morphemeLayerConstraints,
  },
  {
    role: ROLES.TIME_ALIGNMENT,
    name: 'Time Alignment', // i18n-ignore: a layer name, stored
    overlapMode: 'non-overlapping',
    parent: null,
    rules: null,
  },
]);

/**
 * The `plaid` config a substrate token layer IGT makes holds: its role, the
 * provenance a split keeps (see the manual's "Metadata Preserved Across a
 * Split"), and on the word layer the split at a typed space.
 */
export const substratePlaidConfig = (role) => ({
  [ROLE_KEY]: role,
  [PRESERVE_ON_SPLIT_KEY]: [...PROVENANCE_KEYS],
  ...(role === ROLES.WORD ? { [SPLIT_ON_SPACE_KEY]: true } : {}),
});

/**
 * The labels setup gives the sentence-link layers for `setupData`: false
 * for none (an archive of a project that had no such layers), the list it
 * names (an archive's), or undefined for the defaults in the app's language.
 */
export const linkLabelsFor = (setupData) =>
  setupData?.sentenceLinks === false ? false : (setupData?.sentenceLinks?.labels ?? undefined);

/**
 * The layers setup makes under a substrate token layer that are no field,
 * as planned layers (PLAN-SHAPE.md), for the layer `tokenLayerId` of `role`:
 * under the sentence layer, the two that hold links between sentences
 * (domain/sentenceLinks.js), their ids derived from the sentence layer's,
 * with `linkLabels` (linkLabelsFor). None anywhere else, and none when
 * `linkLabels` is false.
 */
export const substrateSpanLayers = (role, tokenLayerId, linkLabels) =>
  role === ROLES.SENTENCE && linkLabels !== false
    ? [plannedSentenceLinkLayers(tokenLayerId, linkLabels)]
    : [];

/** The text layer's `plaid` config. */
export const baselinePlaidConfig = () => ({ [ROLE_KEY]: ROLES.BASELINE });

/**
 * The document metadata fields a project set up with no choice of its own
 * gets, `enabled` saying which are on.
 */
// i18n-ignore: default metadata field names, stored in the project
const DEFAULT_DOCUMENT_METADATA = Object.freeze([
  { name: 'Date', enabled: true, isCustom: false },
  { name: 'Speakers', enabled: true, isCustom: false },
  { name: 'Location', enabled: true, isCustom: false },
  { name: 'Genre', enabled: false, isCustom: false },
  { name: 'Recording Quality', enabled: false, isCustom: false }, // i18n-ignore: stored
  { name: 'Transcriber', enabled: false, isCustom: false },
]);

/** The document metadata setup writes for `setupData`: `[{name}]`. */
export const documentMetadataConfig = (setupData) => {
  const given = setupData.documentMetadata?.enabledFields;
  return (given || DEFAULT_DOCUMENT_METADATA)
    .filter((field) => field.enabled)
    .map((field) => ({ name: field.name }));
};
