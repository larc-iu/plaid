import {
  UPOS_TAGS,
  UNIVERSAL_DEPRELS,
  readVocab,
  readColorMap,
  readFeatureInventory,
} from './udVocab.js';
import { MODES, readVocabMode, readDescriptions } from './udVocabMode.js';
import { shippedDescriptions } from './udVocabDescriptions.js';
import { ROLES, findByRole } from '@larc-iu/plaid-client';
// By its real path: the `node --test` suite has no `@ui` alias.
import { msg, t } from '../../../plaid-ui/src/lib/i18n.js';
import {
  UD_SPAN_CONFIG_KEYS,
  UD_RELATION_CONFIG_KEY,
  UD_ENHANCED_RELATION_CONFIG_KEY,
  hasUdFlag,
  UD_NAMESPACE,
} from '../domain/udConfig.js';
import { igtGlossLayers } from '../../../plaid-ui/src/domain/interlinear.js';

// Half-open containment: a child is contained in a parent iff its range fits
// AND the parent has non-zero remaining extent at the child's begin. This
// excludes a zero-width child sitting exactly at `parent.end`, which would
// otherwise double-attach to both adjacent parents in a partitioning layer.
// Use this everywhere parent/child containment is computed.
export const containsToken = (parent, child) =>
  parent.begin <= child.begin && child.end <= parent.end && child.begin < parent.end;

// The three token layers of the UD hierarchy, bound by their shared role:
// - sentences:  role `sentence`, overlap-mode "partitioning" (root) — tiles the text
// - words:      role `word`, overlap-mode "non-overlapping", parent = sentences — surface tokens
// - morphemes:  role `syntactic-word`, overlap-mode "any", parent = words — UD syntactic
//               words (annotations live here); a sibling of IGT's `morpheme` layer.

// Span layers, all attached to the MORPHEME token layer, flagged by
// UD_SPAN_CONFIG_KEYS (domain/udConfig.js).

// Display labels (UD terminology). The keys are the internal config-flag names
// (kept for interop): `wordTokenLayer` is the orthographic surface layer — a UD
// "token" layer — and `morphemeTokenLayer` holds UD syntactic "words".
const UD_LAYER_LABELS = {
  textLayer: msg('Text layer'),
  sentenceTokenLayer: msg('Sentence layer'),
  wordTokenLayer: msg('Token layer'),
  morphemeTokenLayer: msg('Word layer'),
  form: msg('Form layer'),
  lemma: msg('Lemma layer'),
  upos: msg('UPOS layer'),
  xpos: msg('XPOS layer'),
  features: msg('Features layer'),
  dependency: msg('Dependency relation layer'),
  enhancedDependency: msg('Enhanced dependency relation layer'),
};

// Substrate layers (text + token layers) are bound by their shared ROLE
// (config.plaid.role), so a UD project and a project set up by another app
// resolve the same way. Annotation span / relation layers stay private to UD
// and are bound by the `ud` config flags (findUdSpanLayer/findUdRelationLayer).
const findUdTextLayer = (document) => findByRole(document?.textLayers, ROLES.BASELINE);

const findUdTokenLayerByRole = (textLayer, role) => findByRole(textLayer?.tokenLayers, role);

const findUdSpanLayer = (tokenLayer, configKey) => {
  if (!tokenLayer?.spanLayers) return null;
  return tokenLayer.spanLayers.find((layer) => hasUdFlag(layer.config, configKey)) || null;
};

const findUdRelationLayer = (spanLayer, configKey = UD_RELATION_CONFIG_KEY) => {
  if (!spanLayer?.relationLayers) return null;
  return spanLayer.relationLayers.find((layer) => hasUdFlag(layer.config, configKey)) || null;
};

const EMPTY_MISSING = [
  'textLayer',
  'sentenceTokenLayer',
  'wordTokenLayer',
  'morphemeTokenLayer',
  'form',
  'lemma',
  'upos',
  'xpos',
  'features',
  'dependency',
  'enhancedDependency',
];

export const getUdLayerInfo = (document) => {
  if (!document) {
    return {
      textLayer: null,
      sentenceTokenLayer: null,
      wordTokenLayer: null,
      morphemeTokenLayer: null,
      tokenLayer: null,
      spanLayers: [],
      formLayer: null,
      lemmaLayer: null,
      uposLayer: null,
      xposLayer: null,
      featuresLayer: null,
      relationLayer: null,
      enhancedRelationLayer: null,
      igtMorphemeLayer: null,
      glossLayers: [],
      vocab: {
        upos: UPOS_TAGS,
        xpos: [],
        deprel: UNIVERSAL_DEPRELS,
        featureInventory: readFeatureInventory(null),
      },
      colors: { upos: {}, deprel: {} },
      modes: { upos: MODES.OPEN, xpos: MODES.OPEN, deprel: MODES.OPEN, feats: MODES.OPEN },
      descriptions: { ...shippedDescriptions(), xpos: {} },
      missingLayers: [...EMPTY_MISSING],
      isConfigured: false,
    };
  }

  const missingLayers = [];

  // Text layer
  const textLayer = findUdTextLayer(document);
  if (!textLayer) missingLayers.push('textLayer');

  // Token layers (sentences > words > morphemes), bound by shared role.
  const sentenceTokenLayer = findUdTokenLayerByRole(textLayer, ROLES.SENTENCE);
  if (!sentenceTokenLayer) missingLayers.push('sentenceTokenLayer');

  const wordTokenLayer = findUdTokenLayerByRole(textLayer, ROLES.WORD);
  if (!wordTokenLayer) missingLayers.push('wordTokenLayer');

  // UD's "Morphemes" token layer holds SYNTACTIC WORDS (CoNLL-U words / MWT
  // splits), so its shared role is `syntactic-word`, NOT `morpheme`.
  const morphemeTokenLayer = findUdTokenLayerByRole(textLayer, ROLES.SYNTACTIC_WORD);
  if (!morphemeTokenLayer) missingLayers.push('morphemeTokenLayer');

  // All annotation span layers hang off the morpheme token layer.
  const spanLayers = morphemeTokenLayer?.spanLayers || [];

  const formLayer = findUdSpanLayer(morphemeTokenLayer, UD_SPAN_CONFIG_KEYS.form);
  if (!formLayer) missingLayers.push('form');

  const lemmaLayer = findUdSpanLayer(morphemeTokenLayer, UD_SPAN_CONFIG_KEYS.lemma);
  if (!lemmaLayer) missingLayers.push('lemma');

  const uposLayer = findUdSpanLayer(morphemeTokenLayer, UD_SPAN_CONFIG_KEYS.upos);
  if (!uposLayer) missingLayers.push('upos');

  const xposLayer = findUdSpanLayer(morphemeTokenLayer, UD_SPAN_CONFIG_KEYS.xpos);
  if (!xposLayer) missingLayers.push('xpos');

  const featuresLayer = findUdSpanLayer(morphemeTokenLayer, UD_SPAN_CONFIG_KEYS.features);
  if (!featuresLayer) missingLayers.push('features');

  const relationLayer = lemmaLayer ? findUdRelationLayer(lemmaLayer) : null;
  if (!relationLayer) missingLayers.push('dependency');

  const enhancedRelationLayer = lemmaLayer
    ? findUdRelationLayer(lemmaLayer, UD_ENHANCED_RELATION_CONFIG_KEY)
    : null;
  if (!enhancedRelationLayer) missingLayers.push('enhancedDependency');

  // Another app's interlinear analysis of the same words, shown read-only
  // under them when there is one: the morpheme layer by its role, and the
  // fields on the sentence, word and morpheme layers that are not UD's and
  // declare their scope, as plaid-igt's fields do (plaid-ui's
  // interlinear.js, which plaid-umr reads them by too). Never required,
  // never written.
  const igtMorphemeLayer = findUdTokenLayerByRole(textLayer, ROLES.MORPHEME) ?? null;
  const glossLayers = igtGlossLayers(
    sentenceTokenLayer,
    wordTokenLayer,
    igtMorphemeLayer,
    UD_NAMESPACE,
    { declaredOnly: true },
  );

  const normalizedMissing = Array.from(new Set(missingLayers));
  const shipped = shippedDescriptions();

  return {
    textLayer,
    sentenceTokenLayer,
    wordTokenLayer,
    morphemeTokenLayer,
    // Alias: annotations live under the morpheme layer, so consumers that look up
    // span layers under "the token layer" keep working unchanged.
    tokenLayer: morphemeTokenLayer,
    spanLayers,
    formLayer,
    lemmaLayer,
    uposLayer,
    xposLayer,
    featuresLayer,
    relationLayer,
    enhancedRelationLayer,
    igtMorphemeLayer,
    glossLayers,
    // Controlled vocabularies + color maps, parsed from each layer's `.config`.
    // UPOS is the fixed universal set; DEPREL falls back to the universal 38.
    // Rides the per-version layerInfo cache, so identity is stable across renders.
    vocab: {
      // UPOS defaults to the universal 17 but is project-configurable like the rest.
      upos: readVocab(uposLayer?.config, { fallback: UPOS_TAGS }),
      xpos: readVocab(xposLayer?.config, { fallback: [] }),
      deprel: readVocab(relationLayer?.config, { fallback: UNIVERSAL_DEPRELS }),
      featureInventory: readFeatureInventory(featuresLayer?.config),
    },
    colors: {
      upos: readColorMap(uposLayer?.config),
      deprel: readColorMap(relationLayer?.config),
    },
    // Whether each vocabulary is a suggestion or a rule, and the one-line
    // definitions shown beside a value. Both are sibling config keys: see
    // udVocabMode.js for why they are not folded into `vocab`.
    modes: {
      upos: readVocabMode(uposLayer?.config),
      xpos: readVocabMode(xposLayer?.config),
      deprel: readVocabMode(relationLayer?.config),
      feats: readVocabMode(featuresLayer?.config),
    },
    descriptions: {
      upos: readDescriptions(uposLayer?.config, shipped.upos),
      xpos: readDescriptions(xposLayer?.config),
      deprel: readDescriptions(relationLayer?.config, shipped.deprel),
      // Keyed by the whole `Key=Value` pair, which is what a FEATS span
      // stores and what the picker offers.
      feats: readDescriptions(featuresLayer?.config),
    },
    missingLayers: normalizedMissing,
    isConfigured: normalizedMissing.length === 0,
  };
};

// Every layer a dependency relation can live in. A rule about relations as
// such (none may cross a sentence boundary, all die with their word) is asked
// of each of these, not of the tree alone.
export const dependencyRelationLayers = (layerInfo) =>
  [layerInfo?.relationLayer, layerInfo?.enhancedRelationLayer].filter(Boolean);

// The layers UD's own annotations on a word live in, in the order of
// CoNLL-U's columns. A review (accept, discard) goes over each of these.
export const annotationSpanLayers = (layerInfo) =>
  [
    layerInfo?.formLayer,
    layerInfo?.lemmaLayer,
    layerInfo?.uposLayer,
    layerInfo?.xposLayer,
    layerInfo?.featuresLayer,
  ].filter(Boolean);

export const missingUdLayerLabels = (missingKeys) => {
  if (!Array.isArray(missingKeys)) return [];
  return missingKeys.map((key) => (UD_LAYER_LABELS[key] ? t(UD_LAYER_LABELS[key]) : key));
};
