// What an import makes, as data: the project setup would make for it, and
// each document the engine would write, in the shape core reads them back
// (import/structure.js says the shape). Nothing here talks to a server.
//
//   planNewProject(setupData, {mint, sentenceLinks})  the project a new import makes
//   planBuiltDocument(doc, targets, opts)    one built document under it
//
// A planned project is shaped as `client.projects.get` answers, so what
// reads a project (resolveIgtTargets, fieldRolesOf, the exporters' layer
// discovery) reads a planned one too.
//
// Relative imports only: the fidelity drivers and the converter run this
// from plain node.

import { requireMint } from './mint.js';
import { PLAID_NAMESPACE, IGNORED_TOKENS_KEY, ROLE_KEY, ROLES } from '../../client/roles.js';
import { sameName } from '../../ui/lib/nameKey.js';
import { seedDefaultFields } from '../domain/vocabFields.js';
import { statusFieldSeed } from '../domain/vocabDictionary.js';
import { IGT_NAMESPACE, isOrthographyKey, storedIgnoredTokens } from '../domain/igtConfig.js';
import { newFieldLayer } from '../domain/igtLayerRules.js';
import {
  BASELINE_LAYER_NAME,
  baselinePlaidConfig,
  documentMetadataConfig,
  linkLabelsFor,
  SUBSTRATE_TOKEN_LAYERS,
  substratePlaidConfig,
  substrateSpanLayers,
} from '../domain/igtSubstrate.js';
import { proposeServiceFieldDefaults } from '../domain/serviceFieldDefaults.js';
import { entryRolesByKey } from '../domain/lexiconField.js';
import { withSentenceRoles } from '../domain/sentenceRole.js';
import { TIMING_KEY } from '../domain/wordTimes.js';

const SCOPE_PARENT = { Sentence: ROLES.SENTENCE, Word: ROLES.WORD, Morpheme: ROLES.MORPHEME };

/**
 * The project the setup executor (components/projects/setup/executeSetup.js)
 * makes for `setupData` on a new project, as a planned project: its config,
 * its baseline text layer, the substrate's token layers with their config
 * and rules (domain/igtSubstrate.js), a span layer per field with its
 * config and rules, the orthographies and the ignored-token rule on the word
 * layer, the sentence-link layers (igtSubstrate.js's substrateSpanLayers),
 * the service defaults the fields propose, `initialized`, and the
 * vocabularies (made, seeded as setup seeds them, or borrowed). A
 * substrate-only setup (an archive of a project IGT never set up) is the
 * shared layers it names and the vocabularies, unseeded.
 *
 * `mint` makes each id (required, the caller's id source). `sentenceLinks` (`{labels}`)
 * gives the sentence-link labels when `setupData` names none: an import
 * screen passes the defaults in the app's language. With neither, the fixed
 * English defaults, so a plan never depends on the app's language.
 */
export function planNewProject(setupData, { mint, sentenceLinks } = {}) {
  requireMint(mint, 'planNewProject');
  if (sentenceLinks !== undefined && setupData.sentenceLinks === undefined) {
    setupData = { ...setupData, sentenceLinks };
  }
  // A native archive of a project IGT never set up (R37): only the shared
  // layers it had, each with its role alone, and its vocabularies unseeded.
  const substrate = setupData.substrateOnly ? new Set(setupData.substrateOnly.roles) : null;
  if (substrate) return planSubstrateOnly(setupData, substrate, mint);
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

  // The layers that are no field, after the fields as setup makes them: the
  // links between sentences under the sentence layer.
  for (const layer of SUBSTRATE_TOKEN_LAYERS) {
    const tokenLayer = byRole[layer.role];
    tokenLayer.spanLayers.push(
      ...substrateSpanLayers(layer.role, tokenLayer.id, linkLabelsFor(setupData)),
    );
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
    ...vocabsOf(setupData, mint, true),
  };
}

/**
 * The vocabularies setup makes or borrows for `setupData`, as `{vocabs}`
 * (nothing when there are none): a new one (`new-` id) made here, seeded
 * with the core fields, Status and its list when `seeded` (setup's step 8),
 * and a ticked vocabulary of another project borrowed.
 */
function vocabsOf(setupData, mint, seeded) {
  const rows = (setupData.vocabulary?.vocabularies || []).filter((v) => v.enabled);
  if (!rows.length) return {};
  const vocabs = [];
  for (const v of rows) {
    if (v.isCustom && String(v.id).startsWith('new-')) {
      // A second row of one name is the one setup made already (it reuses
      // a vocabulary of that name), so it makes nothing.
      if (vocabs.some((x) => x.name != null && sameName(x.name, v.name))) continue;
      const seed = statusFieldSeed({ fieldsConfig: seedDefaultFields(), tagsets: {} });
      vocabs.push({
        id: mint(),
        name: v.name,
        ...(seeded
          ? { config: { [IGT_NAMESPACE]: { tagsets: seed.tagsets, fields: seed.fieldsConfig } } }
          : {}),
      });
    } else if (!vocabs.some((x) => x.id === v.id)) {
      vocabs.push({ id: v.id, link: true });
    }
  }
  return vocabs.length ? { vocabs } : {};
}

/**
 * The project setup makes for an archive of a project IGT never set up:
 * the baseline text layer and the shared token layers `roles` names, each
 * with its role and nothing else, parents as the substrate table says when
 * the parent is made too, and the vocabularies unseeded. No IGT config,
 * field or rule.
 */
function planSubstrateOnly(setupData, roles, mint) {
  const projectId = mint();
  const textLayerId = mint();
  const ids = {};
  const tokenLayers = [];
  for (const layer of SUBSTRATE_TOKEN_LAYERS) {
    if (!roles.has(layer.role)) continue;
    ids[layer.role] = mint();
    tokenLayers.push({
      id: ids[layer.role],
      name: layer.name,
      overlapMode: layer.overlapMode,
      parentTokenLayer: layer.parent ? (ids[layer.parent] ?? null) : null,
      config: { [PLAID_NAMESPACE]: { [ROLE_KEY]: layer.role } },
      spanLayers: [],
    });
  }
  return {
    id: projectId,
    name: setupData.basicInfo.projectName,
    textLayers: [
      {
        id: textLayerId,
        name: BASELINE_LAYER_NAME,
        config: { [PLAID_NAMESPACE]: baselinePlaidConfig() },
        tokenLayers,
      },
    ],
    ...vocabsOf(setupData, mint, false),
  };
}

/** `row` with `metadata`, or as it is where there is none. */
export const withMetadata = (row, metadata) =>
  metadata && Object.keys(metadata).length ? { ...row, metadata } : row;

/**
 * One built document (the shape the ELAN and CLDF builds produce:
 * `sentences[].fields`, `words[].{begin, end, fields, morphemes}`, each
 * morpheme `{form, morphType, fields, equals}`, and `alignments`) as a
 * planned document under `targets` (resolveIgtTargets of the project,
 * planned or read), its rows minted in the order the old engines wrote them
 * within each layer:
 *
 *   - the document under `name` with `metadata` (a function of the new id,
 *     or a value), its name taken free ("name (2)") by core,
 *   - a document with an empty body has no text and nothing under it,
 *   - orthography values ride in word metadata, as does a word's time
 *     (`timing`, domain/wordTimes.js), every other field is a span
 *     on its layer, a field with no layer is not written,
 *   - a word the source never segmented has no morpheme rows.
 *
 * Answers `{document, alignmentsSkipped}`: the planned document, and how
 * many aligned segments had no layer to go on.
 */
export function planBuiltDocument(doc, targets, { name, metadata, mint }) {
  requireMint(mint, 'planBuiltDocument');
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
      {
        ...Object.fromEntries(Object.entries(w.fields).filter(([key]) => isOrthographyKey(key))),
        ...(w.timing ? { [TIMING_KEY]: w.timing } : {}),
      },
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
