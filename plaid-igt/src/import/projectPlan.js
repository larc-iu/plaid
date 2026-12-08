// What an import makes, as data: the project setup would make for it, and
// each document the engine would write, in the shape core reads them back
// (import/structure.js says the shape). Nothing here talks to a server.
//
//   planNewProject(setupData, {mint})        the project a new import makes
//   planBuiltDocument(doc, targets, opts)    one built document under it
//
// A planned project is shaped as `client.projects.get` answers, so what
// reads a project (resolveIgtTargets, fieldRolesOf, the exporters' layer
// discovery) reads a planned one too.
//
// Relative imports only: the fidelity drivers and the converter run this
// from plain node.

import { uuidv7, PLAID_NAMESPACE, IGNORED_TOKENS_KEY, ROLES } from '@larc-iu/plaid-client';
import { IGT_NAMESPACE, isOrthographyKey, storedIgnoredTokens } from '../domain/igtConfig.js';
import { newFieldLayer } from '../domain/igtConstraints.js';
import {
  BASELINE_LAYER_NAME,
  baselinePlaidConfig,
  documentMetadataConfig,
  SUBSTRATE_TOKEN_LAYERS,
  substratePlaidConfig,
} from '../domain/igtSubstrate.js';
import { proposeServiceFieldDefaults } from '../domain/serviceFieldDefaults.js';
import { entryRolesByKey } from '../domain/lexiconField.js';
import { withSentenceRoles } from '../domain/sentenceRole.js';

const SCOPE_PARENT = { Sentence: ROLES.SENTENCE, Word: ROLES.WORD, Morpheme: ROLES.MORPHEME };

/**
 * The project the setup executor (components/projects/setup/executeSetup.js)
 * makes for `setupData` on a new project, as a planned project: its config,
 * its baseline text layer, the substrate's token layers with their config
 * and rules (domain/igtSubstrate.js), a span layer per field with its
 * config and rules, the orthographies and the ignored-token rule on the word
 * layer, the service defaults the fields propose, and `initialized`.
 * Vocabularies are not planned yet: a setup that asks for one throws.
 *
 * `mint` makes each id (uuidv7 unless given).
 */
export function planNewProject(setupData, { mint = uuidv7 } = {}) {
  if (setupData.substrateOnly) throw new Error('A substrate-only project is not planned yet.');
  if ((setupData.vocabulary?.vocabularies || []).some((v) => v.enabled !== false)) {
    throw new Error('A project with vocabularies is not planned yet.');
  }
  const projectId = mint();
  const textLayerId = mint();
  const ids = {};
  const tokenLayers = SUBSTRATE_TOKEN_LAYERS.map((layer) => {
    ids[layer.role] = mint();
    return {
      id: ids[layer.role],
      name: layer.name,
      overlapMode: layer.overlapMode,
      parentTokenLayer: layer.parent ? ids[layer.parent] : null,
      config: { [PLAID_NAMESPACE]: substratePlaidConfig(layer.role) },
      constraints: layer.rules ? { [IGT_NAMESPACE]: layer.rules() } : {},
      spanLayers: [],
    };
  });
  const byRole = Object.fromEntries(
    SUBSTRATE_TOKEN_LAYERS.map((layer, i) => [layer.role, tokenLayers[i]]),
  );
  const word = byRole[ROLES.WORD];

  const orthographies = setupData.orthographies?.orthographies;
  if (orthographies) {
    word.config[IGT_NAMESPACE] = {
      ...word.config[IGT_NAMESPACE],
      orthographies: orthographies.filter((o) => !o.isBaseline).map((o) => ({ name: o.name })),
    };
  }

  // A sentence field that states no role gets the one its name proposes.
  const madeFields = [];
  for (const field of withSentenceRoles(setupData.fields?.fields || [])) {
    const parent = byRole[SCOPE_PARENT[field.scope] ?? ROLES.WORD];
    const id = mint();
    parent.spanLayers.push(newFieldLayer(field, undefined, id));
    madeFields.push({
      name: field.name,
      scope: field.scope,
      id,
      lexiconField: field.lexiconField ?? null,
      sentenceRole: field.sentenceRole ?? null,
    });
  }

  if (setupData.fields?.ignoredTokens) {
    word.config[PLAID_NAMESPACE] = {
      ...word.config[PLAID_NAMESPACE],
      [IGNORED_TOKENS_KEY]: storedIgnoredTokens(setupData.fields.ignoredTokens),
    };
  }

  const igt = {
    documentMetadata: documentMetadataConfig(setupData),
    initialized: true,
  };
  if (setupData.serviceFieldDefaults !== false) {
    const proposed = proposeServiceFieldDefaults(madeFields, entryRolesByKey(undefined));
    if (Object.keys(proposed).length) igt.serviceDefaults = proposed;
  }

  return {
    id: projectId,
    name: setupData.basicInfo.projectName,
    config: { [IGT_NAMESPACE]: igt },
    textLayers: [
      {
        id: textLayerId,
        name: BASELINE_LAYER_NAME,
        config: { [PLAID_NAMESPACE]: baselinePlaidConfig() },
        tokenLayers,
      },
    ],
  };
}

const withMetadata = (row, metadata) =>
  metadata && Object.keys(metadata).length ? { ...row, metadata } : row;

/**
 * One built document (the shape the ELAN and CLDF builds produce:
 * `sentences[].fields`, `words[].{begin, end, fields, morphemes}`, each
 * morpheme `{form, morphType, fields, equals}`, and `alignments`) as a
 * planned document under `targets` (resolveIgtTargets of the project,
 * planned or read). What `createDocumentShell`, `writeAlignments` and
 * `writeBuiltDocument` write, in the same order of ids within each layer:
 *
 *   - the document under `name` with `metadata` (a function of the new id,
 *     or a value), its name taken free ("name (2)") by core;
 *   - a document with an empty body has no text and nothing under it;
 *   - orthography values ride in word metadata, every other field is a span
 *     on its layer, a field with no layer is not written;
 *   - a word the source never segmented has no morpheme rows.
 *
 * Answers `{document, alignmentsSkipped}`: the planned document, and how
 * many aligned segments had no layer to go on.
 */
export function planBuiltDocument(doc, targets, { name, metadata, mint = uuidv7 }) {
  const documentId = mint();
  const document = {
    id: documentId,
    name,
    metadata: typeof metadata === 'function' ? metadata(documentId) : metadata,
    freeName: true,
    textLayers: [],
  };
  if (!doc.body?.length) return { document, alignmentsSkipped: 0 };

  const textId = mint();
  const layer = (id) => ({ id, tokens: [], spanLayers: [] });
  const sentenceLayer = layer(targets.sentenceLayerId);
  sentenceLayer.tokens = doc.sentences.map((s) =>
    withMetadata(
      {
        id: mint(),
        begin: s.begin,
        end: s.end,
        ...(s.precedence != null ? { precedence: s.precedence } : {}),
      },
      s.metadata,
    ),
  );

  const alignments = doc.alignments || [];
  const aligned = alignments.length && targets.alignmentLayerId;
  const alignmentLayer = layer(targets.alignmentLayerId);
  if (aligned) {
    alignmentLayer.tokens = alignments.map((a) => ({
      id: mint(),
      begin: a.begin,
      end: a.end,
      metadata: {
        timeBegin: a.timeBegin,
        timeEnd: a.timeEnd,
        ...(a.speaker ? { speaker: a.speaker } : {}),
      },
    }));
  }

  const wordLayer = layer(targets.wordLayerId);
  wordLayer.tokens = doc.words.map((w) =>
    withMetadata(
      { id: mint(), begin: w.begin, end: w.end },
      Object.fromEntries(Object.entries(w.fields).filter(([key]) => isOrthographyKey(key))),
    ),
  );
  const morphemeLayer = layer(targets.morphemeLayerId);
  const morphemes = doc.words.flatMap((w, wi) =>
    (w.morphemes || []).map((m, mi) => ({ w, wi, mi, m })),
  );
  morphemeLayer.tokens = morphemes.map(({ w, mi, m }) =>
    withMetadata(
      { id: mint(), begin: w.begin, end: w.end, precedence: mi + 1 },
      {
        ...(m.form != null ? { form: m.form } : {}),
        ...(m.morphType ? { morphType: m.morphType } : {}),
        ...(m.equals || {}),
      },
    ),
  );

  // Spans by layer, in the order the engine sent them: every sentence's,
  // then every word's, then every morpheme's, each layer's ids minted in
  // that order.
  const byLayer = new Map();
  const add = (owner, tokenId, scope, fields) => {
    for (const [field, value] of Object.entries(fields || {})) {
      if (!value || isOrthographyKey(field)) continue;
      const spanLayerId = targets.spanLayerByScopeName.get(`${scope}:${field}`);
      if (!spanLayerId) continue;
      if (!byLayer.has(spanLayerId)) byLayer.set(spanLayerId, { owner, spans: [] });
      byLayer.get(spanLayerId).spans.push({ tokenId, value });
    }
  };
  doc.sentences.forEach((s, i) =>
    add(sentenceLayer, sentenceLayer.tokens[i].id, 'Sentence', s.fields),
  );
  doc.words.forEach((w, i) => add(wordLayer, wordLayer.tokens[i].id, 'Word', w.fields));
  morphemes.forEach(({ m }, i) =>
    add(morphemeLayer, morphemeLayer.tokens[i].id, 'Morpheme', m.fields),
  );
  for (const [spanLayerId, { owner, spans }] of byLayer) {
    owner.spanLayers.push({
      id: spanLayerId,
      spans: spans.map(({ tokenId, value }) => ({ id: mint(), tokens: [tokenId], value })),
    });
  }

  document.textLayers.push({
    id: targets.textLayerId,
    text: {
      id: textId,
      body: doc.body,
      ...(doc.tokenEdges?.length ? { tokenEdges: doc.tokenEdges } : {}),
    },
    tokenLayers: [sentenceLayer, wordLayer, morphemeLayer, alignmentLayer].filter(
      (l) => l.id && (l.tokens.length || l.spanLayers.length),
    ),
  });
  return { document, alignmentsSkipped: aligned || !alignments.length ? 0 : alignments.length };
}
