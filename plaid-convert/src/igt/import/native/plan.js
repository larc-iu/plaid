// The Plaid IGT archive (docs/native-format.md) as an import plan: a pure
// function from the archive read (readArchive.js) and the screen's answers
// to the project it makes, in the plan's shape (PLAN-SHAPE.md, checked by
// ../planShape.js), with nothing written. `runPlannedImport` sends it.
//
//   planNativeProject(archive, {projectName, takenSlugs, mint, sentenceLinks}) -> plan
//
// It is what setup (planNewProject, from deriveSetupData) and the archive's
// write loop made, decided before anything is written. Archive ids are
// correlation keys, never written: every entity gets a new id, minted here in
// the order the old engine made them (core reads spans, relations and links
// back in id order, and an archive records that order), and a metadata value
// that is exactly the archive id of something the plan makes is written as
// the new id (references.js). With every id minted up front, a reference
// forward (a token naming a later span, a document naming the next, an entry
// naming a token) is written as it should be the first time, so nothing is
// patched after.
//
// Vocabulary items are made IN ARRAY ORDER, the archive's contract that
// keeps the order entries spelled alike are numbered in, each stamped with
// `nativeImportId` (its archive id) where its metadata has room.
//
// Other apps' layers ride along as plain Plaid data (otherLayers.js): made in
// the project part, filled per document. Rules whose truth depends on the
// data (IGT's fields, other apps' rules) are put in force after the last
// request where the data allows (`rulesAfter`), as the old engine did at its
// end.

import { IGNORED_TOKENS_KEY, PLAID_NAMESPACE, ROLES } from '../../../client/roles.js';
import { applyMetadataOps } from '../../../client/metadataOps.js';
import { cpLength } from '../../../client/codepoint.js';
import { entryForm } from '../../../client/entryForms.js';
import { METADATA_KEY_COUNT } from '../coreLimits.js';
import { requireMint } from '../mint.js';
import { importStamp } from '../stamps.js';
import { sameConfig } from '../../../ui/domain/configCells.js';
import { sameName } from '../../../ui/lib/nameKey.js';
import { joined, message } from '../../../messages.js';
import { recordingUploadName, storedFileName } from '../../domain/fileName.js';
import { metadataPatchTo } from '../../domain/metadataPatch.js';
import { proposeEntryRole } from '../../domain/entryRole.js';
import { lexiconFieldChoices } from '../../domain/lexiconField.js';
import { UNCARRIED_PLAID_KEYS, ownTokenLayers, parentsFirst } from '../../domain/otherLayers.js';
import {
  IGT_NAMESPACE,
  TOKENIZE_NEW_TEXT_KEY,
  SHOW_MORPHEMES_KEY,
  findBaselineTextLayer,
  findSentenceTokenLayer,
  findWordTokenLayer,
  findMorphemeTokenLayer,
  readScope,
  orthographyKey,
  TRAINED_MODELS_KEY,
  TRAINED_MODELS_SPLIT_KEY,
  TRAINED_MODELS_SIDES,
} from '../../domain/igtConfig.js';
import { resolveIgtTargets, setupDataFor } from '../projectSetup.js';
import { planNewProject } from '../projectPlan.js';
import { NATIVE_ITEM_KEY } from '../lexicon.js';
import { attributedBody } from './commentAttribution.js';
import { tokenEdges } from './readArchive.js';
import { remapIds } from './otherLayers.js';
import { findSentenceLinkLayers } from '../../domain/sentenceLinks.js';
import { rewriteReferences } from './references.js';

/** The operation an archive import is filed under in History. */
export const NATIVE_OPERATION = {
  label: 'Import Plaid IGT archive', // i18n-ignore: an audit label, stored on the server
  kind: 'import',
  ref: 'format:native',
};

// The manifest's fields as the flat {name, scope} list the shared pipeline
// takes: the archive groups them by scope, everything else names the scope on
// the field.
const manifestFields = (manifest) => {
  const schema = manifest.schema || {};
  return [
    ['sentence', 'Sentence'],
    ['word', 'Word'],
    ['morpheme', 'Morpheme'],
  ].flatMap(([key, scope]) =>
    (schema.fields?.[key] || []).map((f) => ({
      name: f.name,
      scope,
      lang: f.lang ?? null,
      // What the archive records, none (null) included. A record without the
      // key, from an archive made before Lexicon fields, is proposed one from
      // the name by setup, since the import makes the field.
      lexiconField: f.lexiconField,
      // A sentence field's role, the same way.
      ...(scope === 'Sentence' ? { sentenceRole: f.sentenceRole } : {}),
      // And its confirmed translation language, when the record has one.
      ...(scope === 'Sentence' && f.language ? { language: f.language } : {}),
      // And whether the document list shows its progress.
      ...(f.inList === true ? { inList: true } : {}),
    })),
  );
};

/**
 * Whether the archive's project had igt set up (`project.igt`). An archive
 * made before the key says nothing, and every one of those is igt's.
 */
const archiveHasIgt = (manifest) => manifest?.project?.igt !== false;

// This app's own token layers by the manifest key that names each.
const SUBSTRATE_ROLES = [
  ['sentence', ROLES.SENTENCE],
  ['word', ROLES.WORD],
  ['morpheme', ROLES.MORPHEME],
  ['timeAlignment', ROLES.TIME_ALIGNMENT],
];

/** A new project's name: the archive's project's, else the file's name. */
export const nativeProjectName = (manifest, fileName) =>
  manifest.project?.name || fileName.replace(/\.zip$/i, '');

/** What the import record names as its source. */
export const nativeSource = (manifest) => manifest?.project?.name ?? null;

/**
 * The setup-wizard input derived from an archive manifest. `vocabularies` are
 * the archive's (readNativeArchive), whose entry fields a field from an
 * archive made before Lexicon fields is proposed one from: "Gloss (en)" pairs
 * with an entry's `gloss` the archive records in en.
 */
export function deriveSetupData(manifest, projectName, vocabularies = []) {
  const schema = manifest.schema || {};
  // A project igt never set up comes back with only the shared layers it had,
  // and no igt setup (Luke's ruling R37).
  if (!archiveHasIgt(manifest)) {
    return {
      basicInfo: { projectName },
      substrateOnly: {
        roles: SUBSTRATE_ROLES.filter(([key]) => manifest.layers?.[key]).map(([, role]) => role),
      },
      vocabulary: {
        vocabularies: (manifest.vocabularies || []).map((v) => ({
          id: `new-${v.id}`,
          name: v.name,
          enabled: true,
          isCustom: true,
        })),
      },
    };
  }
  const entryFields = lexiconFieldChoices(
    vocabularies.map((v) => ({
      config: {
        [IGT_NAMESPACE]: {
          fields: Object.fromEntries((v.data?.fields || []).map((f) => [f.name, f])),
        },
      },
    })),
  );
  // The links between sentences: the archive's labels, or no link layers
  // for a project the archive says had none (`null`), so it exports as it
  // did. An archive from before the key says nothing, and setup makes them
  // with the defaults as for any new project.
  const links = schema.sentenceLinks;
  const sentenceLinks =
    links === null ? false : Array.isArray(links?.labels) ? { labels: links.labels } : undefined;
  const setupData = setupDataFor({
    entryFields,
    projectName,
    orthographies: (schema.orthographies || []).map((o) => o.name),
    fields: manifestFields(manifest),
    // None here: the plan writes the archive's rule as it is stored, which
    // the wizard's shape would rewrite (it writes all three keys), and an
    // archive that names none leaves the project's alone.
    ignoredTokens: null,
    vocabularies: (manifest.vocabularies || []).map((v) => ({ id: `new-${v.id}`, name: v.name })),
    documentMetadata: (schema.documentMetadata || []).map((m) => m.name),
    // The archive's own service defaults are written as they were, or none.
    serviceFieldDefaults: false,
  });
  return sentenceLinks === undefined ? setupData : { ...setupData, sentenceLinks };
}

/**
 * The ids a document is written to, off the planned project. Throws when a
 * layer or field the archive needs is missing.
 */
function resolveNativeTargets(project, manifest) {
  return resolveIgtTargets(project, manifestFields(manifest), {
    substrateOnly: !archiveHasIgt(manifest),
  });
}

// plaid-dict's namespace, and its address as plaid-dict reads it (trimmed).
const DICT_NAMESPACE = 'dict';
const dictSlug = (config) => {
  const slug = config?.[DICT_NAMESPACE]?.slug;
  return typeof slug === 'string' ? slug.trim() : '';
};

const isMap = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

// Core refuses a metadata map holding more than METADATA_KEY_COUNT keys. An
// entry already at the cap has no room for the import's stamp.
const keyCount = (v) => {
  if (Array.isArray(v)) return v.reduce((n, x) => n + keyCount(x), 0);
  if (v == null || typeof v !== 'object') return 0;
  return Object.values(v).reduce((n, x) => n + 1 + keyCount(x), 0);
};
const fitsCap = (metadata) => keyCount(metadata) <= METADATA_KEY_COUNT;

// Reconstitute token metadata from a word node: stored metadata ∪ the lifted
// orthography values (unset orthographies stay unset).
const wordMetadata = (node) => {
  const metadata = { ...(node.metadata || {}) };
  for (const [name, value] of Object.entries(node.orthographies || {})) {
    metadata[orthographyKey(name)] = value;
  }
  return metadata;
};

// Morpheme node → stored metadata ∪ {form?, morphType?} (present-vs-absent
// preserved: only keys the archive carries are written back).
const morphemeMetadata = (node) => ({
  ...(node.metadata || {}),
  ...('form' in node ? { form: node.form } : {}),
  ...('morphType' in node ? { morphType: node.morphType } : {}),
});

const withMetadata = (row, metadata) =>
  isMap(metadata) && Object.keys(metadata).length ? { ...row, metadata } : row;
// A token's precedence as the archive holds it: written only when set, since
// an unset one is data too.
const withPrecedence = (row, node) =>
  node.precedence != null ? { ...row, precedence: node.precedence } : row;

const anchorNoun = (type) => (type === 'vocab-item' ? 'entry' : (type ?? 'anchor'));

// A vocabulary field's role: what the archive records, none (null) included.
// A record without the key, from an archive made before roles, is given the
// one its name proposes, since the import makes the field.
const entryRoleOf = (f) => (f.role !== undefined ? f.role : proposeEntryRole(f.name));

/**
 * `config[ns][key] = value`, or the key taken out when `value` is
 * undefined, on a config map the plan makes. An emptied namespace stays, as
 * a delete of its last key leaves it.
 */
const setCell = (config, ns, key, value) => {
  if (value === undefined) {
    if (config[ns]) delete config[ns][key];
    return;
  }
  config[ns] = { ...(config[ns] || {}), [key]: value };
};

/**
 * The plan of the archive `archive` (readNativeArchive or readNativeFiles)
 * as a new project named `projectName`. `takenSlugs` are the dictionary
 * addresses other vocabularies the importer can read already have (the
 * screen reads them, the converter has none). `mint` makes each id.
 * `sentenceLinks` (`{labels}`) is planNewProject's, used when the archive
 * names no labels.
 *
 * Answers the plan, with `warnings` (`[{text, document}]`, in the order the
 * old engine gave them), `results: {imported}`, `media` (each recording,
 * read late through the archive's `loadMedia` where it has one), `files` (the
 * project's own files, each with its `bytes`, or read late through its `load`,
 * to upload under a planned id) and `rulesAfter` (IGT's rules, without
 * repair, and other apps' rules).
 */
export function planNativeProject(
  archive,
  { projectName, takenSlugs = [], mint, sentenceLinks } = {},
) {
  requireMint(mint, 'planNativeProject');
  const { manifest } = archive;
  const warnings = [];
  const warn = (text, document = null) => warnings.push({ text, document });
  const igt = archiveHasIgt(manifest);
  const schema = manifest.schema || {};

  // What setup made.
  const project = planNewProject(deriveSetupData(manifest, projectName, archive.vocabularies), {
    mint,
    sentenceLinks,
  });
  const targets = resolveNativeTargets(project, manifest);
  const textLayer = findBaselineTextLayer(project.textLayers || []);
  const ownLayers = textLayer?.tokenLayers || [];
  const words = findWordTokenLayer(ownLayers);
  const morphemes = findMorphemeTokenLayer(ownLayers);
  const linkLayers = findSentenceLinkLayers(findSentenceTokenLayer(ownLayers));

  // "Tokenize new text" is on unless the word layer says false, morphemes
  // show unless the morpheme layer says false, and the ignored-tokens rule
  // is the archive's exactly as stored.
  if (igt && schema.tokenizeNewText === false && words) {
    setCell(words.config, IGT_NAMESPACE, TOKENIZE_NEW_TEXT_KEY, false);
  }
  if (igt && schema.showMorphemes === false && morphemes) {
    setCell(morphemes.config, IGT_NAMESPACE, SHOW_MORPHEMES_KEY, false);
  }
  const ignored = schema.ignoredTokens;
  if (
    ignored != null &&
    words &&
    !sameConfig(words.config?.[PLAID_NAMESPACE]?.[IGNORED_TOKENS_KEY], ignored)
  ) {
    setCell(words.config, PLAID_NAMESPACE, IGNORED_TOKENS_KEY, ignored);
  }

  // The project's annotation manual. A title core would refuse is a warning,
  // as the refusal was.
  const guidelines = [];
  for (const g of (manifest.guidelines || []).filter((x) => x?.title)) {
    if (!String(g.title).trim()) {
      warn(
        message('Guideline "{title}" could not be created: {reason}', {
          title: g.title,
          reason: message('A guideline needs a title.'),
        }),
      );
      continue;
    }
    guidelines.push({ id: mint(), title: g.title, body: g.body || '', pinned: !!g.pinned });
  }
  if (guidelines.length) project.guidelines = guidelines;

  // Each field points back at its tagset, and holds no rule while the
  // documents go in: a field out of force in the archived project may hold
  // two annotations on one unit. `rulesAfter` puts back what the data allows.
  // The fields a model trainer may train for are switched on by their new
  // layer ids. The trainer's status and its models stay on the server the
  // archive came from.
  const fieldByScopeName = new Map();
  for (const tl of ownLayers) {
    for (const sl of tl.spanLayers || [])
      fieldByScopeName.set(`${readScope(sl.config)}:${sl.name}`, sl);
  }
  const trainedFields = {};
  for (const [scopeKey, scope] of [
    ['sentence', 'Sentence'],
    ['word', 'Word'],
    ['morpheme', 'Morpheme'],
  ]) {
    for (const field of schema.fields?.[scopeKey] || []) {
      const layer = fieldByScopeName.get(`${scope}:${field.name}`);
      if (!layer) continue;
      if (field.tagset) setCell(layer.config, IGT_NAMESPACE, 'tagset', field.tagset);
      if (field.trainModel === true) trainedFields[layer.id] = true;
    }
  }
  // The speech-to-text switch, on the time-alignment layer, by that role.
  if (schema.trainSpeechModel === true && targets.alignmentLayerId)
    trainedFields[targets.alignmentLayerId] = true;
  if (igt && Object.keys(trainedFields).length) {
    project.config = project.config || {};
    setCell(project.config, IGT_NAMESPACE, TRAINED_MODELS_KEY, { fields: trainedFields });
  }
  for (const sl of fieldByScopeName.values()) {
    if (readScope(sl.config) && sl.constraints?.[IGT_NAMESPACE]?.length) {
      sl.constraints = { ...sl.constraints, [IGT_NAMESPACE]: [] };
    }
  }

  // Other apps' settings and layers, made in the project part.
  const restored = restoreOtherLayers({
    textLayer,
    manifest,
    layerIds: knownLayerIds(archive, project, targets),
    warn,
    mint,
  });
  const layerIds = restored.ids;

  // Stored app config the setup wizard doesn't cover, as stored but for the
  // layer ids in it. documentMetadata brings each field's tagset back.
  for (const [key, value] of [
    ['autoAnalysis', schema.autoAnalysis],
    ['tagsets', schema.tagsets],
    ['languages', schema.languages],
    ['speakers', schema.speakers],
    ['serviceDefaults', schema.serviceDefaults],
    ['compose', schema.compose],
    ['export', schema.exportPresets],
    ['documentMetadata', schema.documentMetadata],
  ]) {
    if (igt && value != null) {
      project.config = project.config || {};
      setCell(project.config, IGT_NAMESPACE, key, remapIds(value, layerIds));
    }
  }

  restoreLayerNamesAndOrder({ textLayer, manifest, targets, restored });

  // Vocabularies: each archive vocabulary into the one of its name setup made.
  const itemIdMap = new Map();
  // Each comment's author and times as the archive records them, for a
  // reader with no core (core stamps the importer and the time it lands).
  const commentSources = new Map();
  const vocabItems = new Map(); // archive vocab name -> planned items, by archive id
  for (const vocab of archive.vocabularies) {
    const target = (project.vocabs || []).find(
      (v) => v.name != null && sameName(v.name, vocab.name),
    );
    if (!target) {
      warn(
        message('Vocabulary "{name}" is not in the project. Its entries were skipped.', {
          name: vocab.name,
        }),
      );
      continue;
    }
    vocabItems.set(
      vocab,
      planVocabulary({
        target,
        vocabData: vocab.data,
        layerIds,
        takenSlugs,
        itemIdMap,
        warn,
        mint,
        sources: commentSources,
      }),
    );
  }

  // Documents, then every reference in their metadata, now that every id is
  // known.
  const docIdMap = new Map(); // archive document id -> planned id
  const docMaps = new Map(); // archive document id -> {docId, tokenIdMap}
  const planned = [];
  const media = [];
  const skippedSpanLayers = new Set();
  // The token layer each of the project's span layers sits on.
  const hostOf = new Map();
  for (const tl of textLayer?.tokenLayers || []) {
    for (const sl of tl.spanLayers || []) hostOf.set(sl.id, tl.id);
  }
  for (const doc of archive.documents) {
    const p = planDocument({
      docData: doc.data,
      targets,
      restored,
      hostOf,
      linkLayers,
      itemIdMap,
      skippedSpanLayers,
      warn,
      mint,
      sources: commentSources,
    });
    planned.push(p);
    docIdMap.set(doc.data.id, p.document.id);
    docMaps.set(doc.data.id, { docId: p.document.id, tokenIdMap: p.maps.token });
    if (doc.mediaBytes || doc.loadMedia) {
      const archiveName = doc.mediaFile ? doc.mediaFile.split('/').at(-1) : 'media';
      const storedName = storedFileName(doc.mediaName);
      const sendAs = recordingUploadName(storedName, archiveName);
      media.push({
        documentId: p.document.id,
        name: doc.data.name,
        file: doc.mediaBytes ? new File([doc.mediaBytes], sendAs, { lastModified: 0 }) : null,
        ...(doc.loadMedia ? { load: doc.loadMedia } : {}),
        ...(storedName ? { storedName } : {}),
        prepare: true,
      });
    }
  }
  for (const p of planned) p.settle(docIdMap);
  // A project copy hands over the file each document an import made came
  // from, which an archive leaves out: the new document is marked as made
  // from it (copyProject.js), so a later import into the copy knows it.
  archive.documents.forEach((doc, i) => {
    if (!doc.importSource) return;
    const { document } = planned[i];
    document.metadata = importStamp(document.metadata, doc.importSource, document.id);
  });

  // A maintainer's split overrides, by the new document ids.
  const sides = {};
  for (const doc of archive.documents) {
    if (TRAINED_MODELS_SIDES.includes(doc.trainModelSide)) {
      sides[docIdMap.get(doc.data.id)] = doc.trainModelSide;
    }
  }
  if (igt && Object.keys(sides).length) {
    project.config = project.config || {};
    setCell(project.config, IGT_NAMESPACE, TRAINED_MODELS_SPLIT_KEY, sides);
  }

  // Other apps' project settings, with every archive id of a layer, a
  // document or an entry in them, inside longer strings too, the new one.
  const settingIds = new Map([...layerIds, ...docIdMap, ...itemIdMap]);
  for (const [ns, keys] of Object.entries(manifest.otherConfig || {})) {
    if (ns === IGT_NAMESPACE || !isMap(keys)) continue;
    for (const [key, value] of Object.entries(keys)) {
      if (ns === PLAID_NAMESPACE && UNCARRIED_PLAID_KEYS.project.includes(key)) continue;
      project.config = project.config || {};
      setCell(project.config, ns, key, remapIds(value, settingIds));
    }
  }

  // The structure a vocabulary keeps in item metadata (parents, Entry
  // fields, examples), through the maps of everything the plan makes.
  for (const vocab of archive.vocabularies) {
    const made = vocabItems.get(vocab);
    const { patches, dropped } = planVocabRelink(vocab.data, itemIdMap, docMaps, docIdMap);
    if (made) {
      const byId = new Map(made.map((it) => [it.id, it]));
      for (const { id, metadata } of patches) {
        const item = byId.get(id);
        if (!item) continue;
        const next = applyMetadataOps(item.metadata || {}, metadata);
        if (Object.keys(next).length) item.metadata = next;
        else delete item.metadata;
      }
    }
    if (dropped.length) {
      warn(
        message(
          '"{name}": {n, plural, one {# reference pointed at something not in the archive and was dropped} other {# references pointed at something not in the archive and were dropped}} ({examples})',
          {
            name: vocab.data.name,
            n: dropped.length,
            examples: joined(dropped.length > 5 ? [...dropped.slice(0, 5), '…'] : dropped, '; '),
          },
        ),
      );
    }
  }

  // The project's own files, in the archive's order, which the ids keep for
  // two of one name. A file the archive lists and does not hold is left out,
  // and said.
  const files = [];
  for (const f of archive.files || []) {
    const name = storedFileName(f?.name) || storedFileName(f?.file) || 'file';
    if (!f?.bytes && !f?.load) {
      warn(message('"{name}" is listed in the archive but is not in it.', { name }));
      continue;
    }
    files.push({
      id: mint(),
      name,
      type: typeof f.type === 'string' ? f.type : '',
      ...(f.load ? { load: f.load } : { bytes: f.bytes }),
    });
  }

  return {
    project,
    documents: planned.map((p) => p.document),
    media,
    ...(files.length ? { files } : {}),
    warnings,
    results: { imported: planned.length },
    ...(commentSources.size ? { commentSources: Object.fromEntries(commentSources) } : {}),
    rulesAfter: {
      ...(igt ? { igt: { repair: false } } : {}),
      ...(restored.rules.length
        ? {
            other: restored.rules.map((r) => ({
              ...r,
              constraints: remapIds(r.constraints, layerIds),
            })),
          }
        : {}),
    },
  };
}

/**
 * Archive layer id -> planned id for the layers setup made: this app's own
 * text and token layers, its fields (by scope and name) and the
 * vocabularies (by name).
 */
function knownLayerIds(archive, project, targets) {
  const ids = new Map();
  const layers = archive.manifest?.layers || {};
  for (const [key, id] of [
    ['baselineText', targets.textLayerId],
    ['sentence', targets.sentenceLayerId],
    ['word', targets.wordLayerId],
    ['morpheme', targets.morphemeLayerId],
    ['timeAlignment', targets.alignmentLayerId],
  ]) {
    if (layers[key] && id) ids.set(layers[key], id);
  }
  for (const row of layers.spanLayers || []) {
    const id = targets.spanLayerByScopeName?.get(`${row.scope}:${row.name}`);
    if (row.id && id) ids.set(row.id, id);
  }
  for (const vocab of archive.vocabularies || []) {
    const target = (project.vocabs || []).find(
      (v) => v.name != null && sameName(v.name, vocab.name),
    );
    if (vocab.data?.id && target) ids.set(vocab.data.id, target.id);
  }
  return ids;
}

// A warning names what the linguist knows, never the layer underneath: the
// messages choose the words by `role`, a role with its hyphens taken out (a
// message's choices are identifiers), and fall back on `layer`, the role as
// recorded.
const roleValues = (role) => ({
  role: String(role ?? '').replace(/-(\w)/g, (_, c) => c.toUpperCase()),
  layer: role,
});

/**
 * Other apps' project settings and layers, as the archive's `otherConfig`
 * and `otherLayers` describe them, made in the planned project: settings on
 * this app's own layers, span layers on its token layers (a field it made,
 * or one no field is), token layers it does not own (parents first) with
 * their span and relation layers. Every archive layer id in a setting names
 * the layer made for it. Answers `{ids, tokenLayers, spanLayers,
 * relationLayers, order, rules}`: archive id to planned id, the archive
 * token layer ids in the order made, and each layer's rules to declare once
 * the documents are in.
 */
function restoreOtherLayers({ textLayer, manifest, layerIds, warn, mint }) {
  const out = {
    ids: new Map(),
    tokenLayers: new Map(), // archive id -> {id, overlapMode}
    spanLayers: new Map(), // archive id -> {id, host}
    relationLayers: new Map(), // archive id -> id
    // planned relation layer id -> {spanLayer, tokenLayer} it sits under
    relationHosts: new Map(),
    order: [],
    rules: [],
  };
  const own = new Map();
  const described = manifest?.otherLayers || {};
  // Settings are written once every layer is made, with each archive layer id
  // in them the new layer's: a setting may name a layer made after it.
  const writes = [];
  const writeConfig = (node, config, skip = [], skipKeys = {}) =>
    writes.push({ node, config, skip, skipKeys });
  const keepRules = (kind, layer, row) => {
    if (!isMap(row?.constraints) || !Object.keys(row.constraints).length) return;
    out.rules.push({
      kind,
      layerId: layer.id,
      name: row.name ?? layer.name ?? null,
      constraints: row.constraints,
      stored: layer.constraints ?? null,
    });
  };
  const finish = () => {
    out.ids = new Map([...layerIds, ...own]);
    out.tokenLayers.forEach((l, archiveId) => out.ids.set(archiveId, l.id));
    out.spanLayers.forEach((l, archiveId) => out.ids.set(archiveId, l.id));
    out.relationLayers.forEach((id, archiveId) => out.ids.set(archiveId, id));
    for (const { node, config, skip, skipKeys } of writes) {
      for (const [ns, keys] of Object.entries(remapIds(config || {}, out.ids))) {
        if (skip.includes(ns) || !isMap(keys)) continue;
        for (const [key, value] of Object.entries(keys)) {
          if (skipKeys[ns]?.includes(key)) continue;
          node.config = node.config || {};
          setCell(node.config, ns, key, value);
        }
      }
    }
    return out;
  };

  if (!textLayer) return finish();
  const tokenLayers = textLayer.tokenLayers;
  const ownByRole = new Map(ownTokenLayers(tokenLayers));
  const archived = manifest?.layers || {};
  if (archived.baselineText) own.set(archived.baselineText, textLayer.id);
  for (const [key, role] of SUBSTRATE_ROLES) {
    const layer = ownByRole.get(role);
    if (archived[key] && layer) own.set(archived[key], layer.id);
  }
  const relationLayersOf = (spanLayer, hostId, rows) => {
    for (const row of rows || []) {
      const layer = { id: mint(), name: row.name };
      spanLayer.relationLayers = [...(spanLayer.relationLayers || []), layer];
      out.relationLayers.set(row.id, layer.id);
      out.relationHosts.set(layer.id, { spanLayer: spanLayer.id, tokenLayer: hostId });
      keepRules('relation', layer, row);
      writeConfig(layer, row.config);
    }
  };

  // What other namespaces this app's own text and token layers hold.
  for (const [role, config] of Object.entries(described.config || {})) {
    const isText = role === ROLES.BASELINE;
    const layer = isText ? textLayer : ownByRole.get(role);
    if (!layer) {
      warn(
        message(
          "Another app's settings for {role, select, baseline {the text} sentence {sentences} word {words} syntacticWord {syntactic words} morpheme {morphemes} timeAlignment {time alignment} other {{layer}}} skipped (the project is not set up for {role, select, baseline {the text} sentence {sentences} word {words} syntacticWord {syntactic words} morpheme {morphemes} timeAlignment {time alignment} other {{layer}}})",
          roleValues(role),
        ),
      );
      continue;
    }
    writeConfig(layer, config, [IGT_NAMESPACE], { [PLAID_NAMESPACE]: UNCARRIED_PLAID_KEYS.layer });
  }
  for (const [role, constraints] of Object.entries(described.constraints || {})) {
    const layer = ownByRole.get(role);
    if (layer) keepRules('token', layer, { name: layer.name, constraints });
  }

  // Span layers on this app's own token layers: a field setup made, or one
  // no field is, made on the token layer it sat on.
  for (const row of described.spanLayers || []) {
    const host = ownByRole.get(row.tokenLayer);
    let layer = null;
    if (host && row.scope) {
      layer = (host.spanLayers || []).find(
        // name-ok: within one project, the archive's own layers (ruling C4)
        (sl) => readScope(sl.config) === row.scope && sl.name === row.name,
      );
    } else if (host) {
      layer = { id: mint(), name: row.name };
      host.spanLayers = [...(host.spanLayers || []), layer];
    }
    if (!layer) {
      warn(
        host
          ? message('Another app\'s annotations "{name}" skipped (no {scope} field of that name)', {
              name: row.name,
              scope: row.scope,
            })
          : message(
              'Another app\'s annotations "{name}" skipped (the project is not set up for {role, select, baseline {the text} sentence {sentences} word {words} syntacticWord {syntactic words} morpheme {morphemes} timeAlignment {time alignment} other {{layer}}})',
              { name: row.name, ...roleValues(row.tokenLayer) },
            ),
      );
      continue;
    }
    out.spanLayers.set(row.id, { id: layer.id, host: host.id });
    keepRules('span', layer, row);
    writeConfig(layer, row.config, [IGT_NAMESPACE]);
    relationLayersOf(layer, host.id, row.relationLayers);
  }

  // Token layers this app does not own, parents first.
  for (const row of parentsFirst(described.tokenLayers || [], (r) => r.parent?.id ?? null)) {
    let parentId = null;
    if (row.parent?.role) parentId = ownByRole.get(row.parent.role)?.id ?? null;
    else if (row.parent?.id) parentId = out.tokenLayers.get(row.parent.id)?.id ?? null;
    if (row.parent && !parentId) {
      warn(
        message(
          'Another app\'s annotations "{name}" skipped (the archive gives no place for them)',
          { name: row.name },
        ),
      );
      continue;
    }
    const overlapMode = row.overlapMode ?? 'any';
    const layer = {
      id: mint(),
      name: row.name,
      overlapMode,
      parentTokenLayer: parentId,
      spanLayers: [],
    };
    tokenLayers.push(layer);
    out.tokenLayers.set(row.id, { id: layer.id, overlapMode });
    out.order.push(row.id);
    keepRules('token', layer, row);
    writeConfig(layer, row.config);
    for (const spanRow of row.spanLayers || []) {
      const spanLayer = { id: mint(), name: spanRow.name };
      layer.spanLayers.push(spanLayer);
      out.spanLayers.set(spanRow.id, { id: spanLayer.id, host: layer.id });
      keepRules('span', spanLayer, spanRow);
      writeConfig(spanLayer, spanRow.config);
      relationLayersOf(spanLayer, layer.id, spanRow.relationLayers);
    }
  }
  return finish();
}

/**
 * This app's layers named as the archive names them, and the baseline's
 * token layers in the archive's order (`layers.tokenLayerOrder`), the ones
 * it does not name after, in the order they were made. The plan makes each
 * layer in the order listed, parents first, so the order is the text
 * layer's `tokenLayerOrder`, which core moves them into.
 */
function restoreLayerNamesAndOrder({ textLayer, manifest, targets, restored }) {
  if (!textLayer) return;
  const names = manifest.layers?.names || {};
  if (names.baselineText && textLayer.name !== names.baselineText) {
    textLayer.name = names.baselineText;
  }
  const idOfRole = {
    [ROLES.SENTENCE]: targets.sentenceLayerId,
    [ROLES.WORD]: targets.wordLayerId,
    [ROLES.MORPHEME]: targets.morphemeLayerId,
    [ROLES.TIME_ALIGNMENT]: targets.alignmentLayerId,
  };
  const byId = new Map(textLayer.tokenLayers.map((tl) => [tl.id, tl]));
  for (const [key, role] of SUBSTRATE_ROLES) {
    const layer = byId.get(idOfRole[role]);
    if (layer && names[key] && layer.name !== names[key]) layer.name = names[key];
  }
  const wanted = (manifest.layers?.tokenLayerOrder || [])
    .map((row) => (row.role != null ? idOfRole[row.role] : restored.tokenLayers.get(row.id)?.id))
    .filter((id) => id != null);
  if (wanted.length < 2) return;
  const current = textLayer.tokenLayers.map((tl) => tl.id);
  const order = [...new Set(wanted)].filter((id) => current.includes(id));
  order.push(...current.filter((id) => !order.includes(id)));
  // The layers are made in the order listed, parents first, and then moved
  // into this one (core's shift, one step a request).
  if (order.some((id, i) => id !== current[i])) textLayer.tokenLayerOrder = order;
}

/**
 * One archive vocabulary into `target` (the planned vocabulary setup made of
 * its name): its field list, tagsets and other apps' settings as the old
 * engine wrote them over setup's seed, and its items in array order, each
 * stamped, then the comments on them. Fills `itemIdMap` (archive item id ->
 * planned id). Answers the planned items.
 */
function planVocabulary({
  target,
  vocabData,
  layerIds,
  takenSlugs,
  itemIdMap,
  warn,
  mint,
  sources,
}) {
  const config = (target.config = target.config || {});
  // The field list first, as the vocabulary stores it. A field's `tagset`
  // names one of the vocabulary's own tagsets, `lang` a FLEx custom field's
  // writing system. Both only when the archive has them.
  if (vocabData.fields?.length) {
    const fields = Object.fromEntries(
      vocabData.fields.map((f) => [
        f.name,
        {
          inline: !!f.inline,
          ...(f.tagset ? { tagset: f.tagset } : {}),
          ...(f.lang ? { lang: f.lang } : {}),
          ...(f.type != null ? { type: f.type } : {}),
          ...(f.many != null ? { many: f.many } : {}),
          ...(f.scope != null ? { scope: f.scope } : {}),
          ...(entryRoleOf(f) ? { role: entryRoleOf(f) } : {}),
        },
      ]),
    );
    setCell(config, IGT_NAMESPACE, 'fields', fields);
  } else if (vocabData.fields === null) {
    setCell(config, IGT_NAMESPACE, 'fields', undefined);
  }
  // The tagsets go in whole, like the fields: setup seeds a Status list for
  // the Status field it seeds, and an archive whose fields replaced that
  // field must not leave its list behind governing nothing.
  if (vocabData.tagsets && Object.keys(vocabData.tagsets).length) {
    setCell(config, IGT_NAMESPACE, 'tagsets', vocabData.tagsets);
  } else if (vocabData.fields?.length || vocabData.fields === null) {
    setCell(config, IGT_NAMESPACE, 'tagsets', undefined);
  }
  // Other apps' namespaces, verbatim (plaid-dict's publication record),
  // except a dictionary address another dictionary already has: the copy
  // has no address until one is picked on the dictionary's setup screen
  // (ruled 2026-09-27).
  const slug = dictSlug(vocabData.config);
  const takenSlug = slug && takenSlugs.includes(slug) ? slug : null;
  if (takenSlug) {
    warn(
      message(
        '"{name}": dictionary address /{address} is already in use. Imported with no address.',
        {
          name: vocabData.name,
          address: takenSlug,
        },
      ),
    );
  }
  for (const [ns, keys] of Object.entries(vocabData.config || {})) {
    if (ns === IGT_NAMESPACE || !keys || typeof keys !== 'object') continue;
    for (const [key, archived] of Object.entries(keys)) {
      if (takenSlug && ns === DICT_NAMESPACE && key === 'slug') continue;
      setCell(config, ns, key, remapIds(archived, layerIds));
    }
  }
  if (!Object.keys(config).length) delete target.config;

  // An entry form is stored without its affix or clitic markers, and markers
  // that name a type set it. An entry whose metadata is at the cap is made
  // without the stamp.
  const items = (vocabData.items || []).map((it) => {
    const read = entryForm(it.metadata?.morphType ?? null, it.form);
    const metadata = { ...(it.metadata || {}) };
    if (read.morphType) metadata.morphType = read.morphType;
    const stamped = fitsCap({ ...(it.metadata || {}), [NATIVE_ITEM_KEY]: it.id })
      ? { ...metadata, [NATIVE_ITEM_KEY]: it.id }
      : metadata;
    const item = withMetadata({ id: mint(), form: read.form }, stamped);
    itemIdMap.set(it.id, item.id);
    return item;
  });
  if (items.length) target.items = items;

  const comments = planComments({
    name: vocabData.name,
    comments: vocabData.comments || [],
    anchorFor: (anchor) => (anchor?.type === 'vocab-item' ? itemIdMap.get(anchor.id) : null),
    warn,
    mint,
    sources,
  });
  if (comments.length) target.comments = comments;
  return items;
}

/**
 * An archive's comments as comments on what the plan makes, through
 * `anchorFor`. Authorship cannot be kept (core stamps the author and the
 * time from whoever sends the import), so the original attribution is the
 * note `attributedBody` puts at the top of the body.
 */
function planComments({ name, comments, anchorFor, warn, mint, sources, document = null }) {
  let unattributed = 0;
  const out = [];
  for (const c of comments) {
    const entityId = anchorFor(c.anchor);
    if (!entityId) {
      warn(
        message('"{name}": a comment was skipped (its {anchor} did not survive the import)', {
          name,
          anchor: anchorNoun(c.anchor?.type),
        }),
        document,
      );
      continue;
    }
    const { body, attributed } = attributedBody(c);
    if (!attributed) unattributed += 1;
    out.push({
      entityType: c.anchor.type,
      entityId,
      body,
      anchorLabel: c.anchorLabel ?? null,
      source: {
        author: c.author ?? null,
        createdAt: c.createdAt ?? null,
        updatedAt: c.updatedAt ?? null,
      },
    });
  }
  if (unattributed > 0) {
    warn(
      message(
        '"{name}": {n} comment(s) were too long to carry their original attribution, so they were imported unchanged.',
        { name, n: unattributed },
      ),
      document,
    );
  }
  return out.map((c) => {
    const id = mint();
    sources.set(id, c.source);
    return {
      id,
      entityType: c.entityType,
      entityId: c.entityId,
      body: c.body,
      ...(c.anchorLabel ? { anchorLabel: c.anchorLabel } : {}),
    };
  });
}

/**
 * One archive document as a planned document. Answers `{document, maps,
 * settle}`: `maps.token` is archive token id -> planned id (what the
 * vocabularies' examples name), and `settle(docIdMap)` writes every
 * reference in the document's metadata once every document's id is known.
 */
function planDocument({
  docData,
  targets,
  restored,
  hostOf,
  linkLayers,
  itemIdMap,
  skippedSpanLayers,
  warn,
  mint,
  sources,
}) {
  const name = docData.name;
  const say = (text) => warn(text, name);
  const maps = {
    token: new Map(),
    span: new Map(),
    relation: new Map(),
    text: new Map(),
    link: new Map(),
  };
  const documentId = mint();
  const document = { id: documentId, name, freeName: true, textLayers: [] };
  // Each row with metadata, kept to rewrite its references at the end.
  const withRefs = [];
  const meta = (row, metadata) => {
    const out = withMetadata(row, metadata);
    if (out.metadata) withRefs.push(out);
    return out;
  };

  const body = docData.baseline?.body ?? '';
  const sentences = docData.sentences || [];
  const words = sentences.flatMap((s) => s.words || []);
  const orphansBy = (layer) => (docData.orphanTokens || []).filter((x) => x.layer === layer);

  // The document's token layers, by id, in the order their tokens are made
  // (a parent's before its children's), each with its span layers.
  const layers = new Map();
  const layerOf = (id) => {
    if (!layers.has(id)) layers.set(id, { id, tokens: [], spans: new Map() });
    return layers.get(id);
  };
  const spanLayerOf = (hostId, spanLayerId) => {
    const host = layerOf(hostId);
    if (!host.spans.has(spanLayerId)) {
      host.spans.set(spanLayerId, { id: spanLayerId, spans: [], relations: new Map() });
    }
    return host.spans.get(spanLayerId);
  };

  const tokens = (layerId, rows) => {
    if (!rows.length) return;
    const layer = layerOf(layerId);
    for (const { node, metadata } of rows) {
      const token = meta(
        withPrecedence({ id: mint(), begin: node.begin, end: node.end }, node),
        metadata,
      );
      layer.tokens.push(token);
      if (node.id != null) maps.token.set(node.id, token.id);
    }
  };

  const keepText = docData.baseline?.textId != null;
  let text = null;
  if (body.length || keepText) {
    text = meta(
      {
        id: mint(),
        body,
        // where the tokens begin and end, so the server composes the body as
        // it was read (a character a token edge falls inside stays decomposed)
        ...(body === body.normalize('NFC')
          ? {}
          : { tokenEdges: [...tokenEdges(docData, cpLength(body))] }),
      },
      docData.baseline?.metadata,
    );
    if (keepText) maps.text.set(docData.baseline.textId, text.id);
    document.textLayers.push({ id: targets.textLayerId, text });

    // Sentences with the orphan sentence tokens, one partition.
    tokens(
      targets.sentenceLayerId,
      [...sentences, ...orphansBy('sentence')].map((s) => ({
        node: s,
        metadata: { ...(s.metadata || {}) },
      })),
    );
    tokens(targets.wordLayerId, [
      ...words.map((w) => ({ node: w, metadata: wordMetadata(w) })),
      ...orphansBy('word').map((x) => ({ node: x, metadata: { ...(x.metadata || {}) } })),
    ]);
    tokens(targets.morphemeLayerId, [
      ...words
        .flatMap((w) => w.morphemes || [])
        .map((m) => ({ node: m, metadata: morphemeMetadata(m) })),
      ...orphansBy('morpheme').map((x) => ({ node: x, metadata: { ...(x.metadata || {}) } })),
    ]);

    // Time alignment, with times folded back into metadata.
    const alignment = docData.alignment || [];
    if (alignment.length) {
      if (targets.alignmentLayerId) {
        tokens(
          targets.alignmentLayerId,
          alignment.map((a) => ({
            node: a,
            // Only the times the segment has: one not timed yet has neither.
            metadata: {
              ...('timeBegin' in a ? { timeBegin: a.timeBegin } : {}),
              ...('timeEnd' in a ? { timeEnd: a.timeEnd } : {}),
              ...(a.metadata || {}),
            },
          })),
        );
      } else {
        say(
          message(
            '"{name}": {n, plural, one {# time-aligned segment} other {# time-aligned segments}} skipped. This project is not set up for time alignment.',
            { name, n: alignment.length },
          ),
        );
      }
    }

    planSpans({
      docData,
      targets,
      restored,
      maps,
      skippedSpanLayers,
      say,
      mint,
      spanLayerOf,
      hostOf,
      meta,
    });
    planSentenceLinks({ docData, maps, linkLayers, targets, spanLayerOf, say, mint, meta });
    if (docData.otherLayers) {
      planOtherLayerData({ docData, restored, maps, say, mint, layerOf, spanLayerOf, meta });
    }
    const links = planLinks({ docData, maps, itemIdMap, say, mint, meta });
    if (links.length) document.vocabLinks = links;
  } else if ((docData.otherLayers?.tokens || []).some((entry) => entry.tokens?.length)) {
    // Tokens need a text to sit on, and a document with an empty baseline
    // gets none.
    say(message('"{name}": tokens from another app skipped (the document has no text)', { name }));
  }

  const comments = planComments({
    name,
    comments: docData.comments || [],
    anchorFor: (anchor) => {
      switch (anchor?.type) {
        case 'document':
          return documentId;
        case 'text':
          return text?.id ?? null;
        case 'token':
          return maps.token.get(anchor.id);
        case 'span':
          return maps.span.get(anchor.id);
        case 'relation':
          return maps.relation.get(anchor.id);
        default:
          return null;
      }
    },
    warn,
    mint,
    sources,
    document: name,
  });
  if (comments.length) document.comments = comments;

  // The token layers as the plan lists them: this app's in the substrate's
  // order, then the others' in the order they were made (parents first).
  if (text) {
    const order = [
      targets.sentenceLayerId,
      targets.wordLayerId,
      targets.morphemeLayerId,
      targets.alignmentLayerId,
      ...restored.order.map((id) => restored.tokenLayers.get(id)?.id),
    ];
    const rank = (id) => {
      const at = order.indexOf(id);
      return at < 0 ? Infinity : at;
    };
    document.textLayers[0].tokenLayers = [...layers.values()]
      .sort((a, b) => rank(a.id) - rank(b.id))
      .map((l) => ({
        id: l.id,
        ...(l.tokens.length ? { tokens: l.tokens } : {}),
        ...(l.spans.size
          ? {
              spanLayers: [...l.spans.values()].map((sl) => ({
                id: sl.id,
                ...(sl.spans.length ? { spans: sl.spans } : {}),
                ...(sl.relations.size
                  ? {
                      relationLayers: [...sl.relations].map(([id, relations]) => ({
                        id,
                        relations,
                      })),
                    }
                  : {}),
              })),
            }
          : {}),
      }));
  }

  const docMetadata = docData.metadata || {};
  return {
    document,
    maps,
    settle(docIdMap) {
      const lookup = (id) =>
        maps.token.get(id) ??
        maps.span.get(id) ??
        maps.relation.get(id) ??
        maps.text.get(id) ??
        maps.link.get(id) ??
        itemIdMap.get(id) ??
        (id === docData.id ? documentId : docIdMap.get(id));
      for (const row of withRefs) row.metadata = rewriteReferences(row.metadata, lookup);
      const metadata = rewriteReferences(docMetadata, lookup);
      if (isMap(metadata) && Object.keys(metadata).length) document.metadata = metadata;
    },
  };
}

/**
 * This app's annotations and the extras: tree entries deduped by span id
 * (entries sharing an id are one span over the union of their tokens), an
 * extraSpans record with a tree entry's id taking its place, each made on
 * its field or the other app's layer the archive names, in the order the
 * archive says the project held them, grouped by layer as the bulk create
 * took them, which is the order their ids are minted in.
 */
function planSpans({
  docData,
  targets,
  restored,
  maps,
  skippedSpanLayers,
  say,
  mint,
  spanLayerOf,
  hostOf,
  meta,
}) {
  const name = docData.name;
  const authoritativeExtraIds = new Set(
    (docData.extraSpans || []).map((s) => s.id).filter((id) => id != null),
  );
  const spansById = new Map();
  const addEntry = (scope, fieldName, entry, oldTokenId) => {
    if (!entry || authoritativeExtraIds.has(entry.id)) return;
    const key = entry.id ?? `${scope}:${fieldName}:${oldTokenId}`;
    let agg = spansById.get(key);
    if (!agg) {
      agg = {
        id: entry.id ?? null,
        order: entry.order ?? null,
        scope,
        fieldName,
        tokens: [],
        value: entry.value ?? null,
        metadata: entry.metadata,
      };
      spansById.set(key, agg);
    }
    agg.tokens.push(oldTokenId);
  };
  for (const s of docData.sentences || []) {
    for (const [field, entry] of Object.entries(s.fields || {}))
      addEntry('Sentence', field, entry, s.id);
    for (const w of s.words || []) {
      for (const [field, entry] of Object.entries(w.fields || {}))
        addEntry('Word', field, entry, w.id);
      for (const m of w.morphemes || []) {
        for (const [field, entry] of Object.entries(m.fields || {})) {
          addEntry('Morpheme', field, entry, m.id);
        }
      }
    }
  }
  const specs = [];
  const resolve = (
    scope,
    field,
    tokens,
    value,
    metadata,
    archiveId,
    order,
    archiveLayerId = null,
  ) => {
    const tokenIds = tokens.map((x) => maps.token.get(x)).filter(Boolean);
    if (tokenIds.length !== tokens.length) {
      say(
        message('"{name}": a "{field}" value was skipped (annotates nothing in the archive)', {
          name,
          field,
        }),
      );
      return;
    }
    const restoredLayer = archiveLayerId == null ? null : restored.spanLayers.get(archiveLayerId);
    const spanLayerId =
      restoredLayer?.id ?? targets.spanLayerByScopeName.get(`${scope}:${field}`) ?? null;
    if (!spanLayerId) {
      const key = `${scope}:${field}`;
      if (!skippedSpanLayers.has(key)) {
        skippedSpanLayers.add(key);
        say(message('Field "{field}" skipped (the archive does not describe it)', { field }));
      }
      return;
    }
    specs.push({ spanLayerId, tokens: tokenIds, value, metadata, archiveId, order });
  };
  for (const agg of spansById.values()) {
    resolve(agg.scope, agg.fieldName, agg.tokens, agg.value, agg.metadata, agg.id, agg.order);
  }
  for (const extra of docData.extraSpans || []) {
    resolve(
      extra.layer?.scope ?? null,
      extra.layer?.name,
      extra.tokens || [],
      extra.value ?? null,
      extra.metadata,
      extra.id ?? null,
      extra.order ?? null,
      extra.layer?.id ?? null,
    );
  }
  // In the order the archive says the project held them, so the one the
  // editor shows among several on a token is the one it showed there, then
  // a layer at a time as the bulk endpoint took them.
  specs.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity));
  const byLayer = new Map();
  for (const s of specs) {
    if (!byLayer.has(s.spanLayerId)) byLayer.set(s.spanLayerId, []);
    byLayer.get(s.spanLayerId).push(s);
  }
  for (const [spanLayerId, list] of byLayer) {
    const layer = spanLayerOf(hostOf.get(spanLayerId), spanLayerId);
    for (const s of list) {
      const span = meta(
        { id: mint(), tokens: s.tokens, value: s.value },
        s.metadata ? s.metadata : undefined,
      );
      layer.spans.push(span);
      if (s.archiveId != null) maps.span.set(s.archiveId, span.id);
    }
  }
}

/**
 * One document's share of other apps' layers: its tokens (parents first),
 * then the spans on them, then every relation, each resolved through the
 * maps this app's own rows went into. What cannot be placed is counted in a
 * warning per layer.
 */
function planOtherLayerData({ docData, restored, maps, say, mint, layerOf, spanLayerOf, meta }) {
  const data = docData.otherLayers;
  const name = docData.name;
  const rank = (entry) => {
    const at = restored.order.indexOf(entry.layer);
    return at < 0 ? Infinity : at;
  };
  for (const { layer: oldLayerId, tokens: rows } of [...(data.tokens || [])].sort(
    (a, b) => rank(a) - rank(b),
  )) {
    if (!rows?.length) continue;
    const layer = restored.tokenLayers.get(oldLayerId);
    if (!layer) {
      say(
        message(
          '"{name}": {n, plural, one {# token} other {# tokens}} from another app skipped (the archive gives no place for them)',
          { name, n: rows.length },
        ),
      );
      continue;
    }
    const into = layerOf(layer.id);
    for (const x of rows) {
      const token = meta(withPrecedence({ id: mint(), begin: x.begin, end: x.end }, x), x.metadata);
      into.tokens.push(token);
      if (x.id != null) maps.token.set(x.id, token.id);
    }
  }
  for (const { layer: oldLayerId, spans: rows } of data.spans || []) {
    if (!rows?.length) continue;
    const spanLayer = restored.spanLayers.get(oldLayerId);
    if (!spanLayer) {
      say(
        message(
          '"{name}": {n, plural, one {# annotation} other {# annotations}} from another app skipped (the archive gives no place for them)',
          { name, n: rows.length },
        ),
      );
      continue;
    }
    const into = spanLayerOf(spanLayer.host, spanLayer.id);
    let kept = 0;
    for (const s of rows) {
      const tokenIds = (s.tokens || []).map((x) => maps.token.get(x));
      if (!tokenIds.length || tokenIds.some((x) => !x)) continue;
      kept += 1;
      const span = meta({ id: mint(), tokens: tokenIds, value: s.value ?? null }, s.metadata);
      into.spans.push(span);
      if (s.id != null) maps.span.set(s.id, span.id);
    }
    if (kept < rows.length) {
      say(
        message(
          '"{name}": {n, plural, one {# annotation} other {# annotations}} from another app skipped (unresolvable tokens)',
          { name, n: rows.length - kept },
        ),
      );
    }
  }
  for (const { layer: oldLayerId, relations: rows } of data.relations || []) {
    if (!rows?.length) continue;
    const relationLayerId = restored.relationLayers.get(oldLayerId);
    if (!relationLayerId) {
      say(
        message(
          '"{name}": {n, plural, one {# relation} other {# relations}} from another app skipped (the archive gives no place for them)',
          { name, n: rows.length },
        ),
      );
      continue;
    }
    const host = restored.relationHosts.get(relationLayerId);
    const into = spanLayerOf(host.tokenLayer, host.spanLayer);
    if (!into.relations.has(relationLayerId)) into.relations.set(relationLayerId, []);
    const list = into.relations.get(relationLayerId);
    let kept = 0;
    for (const r of rows) {
      const source = maps.span.get(r.source);
      const target = maps.span.get(r.target);
      if (!source || !target) continue;
      kept += 1;
      const relation = meta({ id: mint(), source, target, value: r.value ?? null }, r.metadata);
      list.push(relation);
      if (r.id != null) maps.relation.set(r.id, relation.id);
    }
    if (kept < rows.length) {
      say(
        message(
          '"{name}": {n, plural, one {# relation} other {# relations}} skipped (unresolvable annotations)',
          { name, n: rows.length - kept },
        ),
      );
    }
  }
}

/**
 * The document's links between sentences (`docData.sentenceLinks`, by
 * archive sentence id): a span on each sentence they join, in the order the
 * links first name them, then each link as a relation between two of them,
 * in the archive's order, its new id in `maps.relation`. A link whose
 * sentence the document does not hold, or any link when the project has no
 * link layers, is reported and skipped.
 */
function planSentenceLinks({ docData, maps, linkLayers, targets, spanLayerOf, say, mint, meta }) {
  const links = docData.sentenceLinks || [];
  if (!links.length) return;
  const name = docData.name;
  if (!linkLayers.ends || !linkLayers.links) {
    say(
      message(
        '"{name}": {n, plural, one {# sentence link} other {# sentence links}} skipped. This project has no sentence links.',
        { name, n: links.length },
      ),
    );
    return;
  }
  const sentenceIds = new Set((docData.sentences || []).map((s) => s.id));
  const held = (id) => sentenceIds.has(id) && maps.token.has(id);
  const kept = links.filter((l) => held(l.source) && held(l.target));
  if (kept.length < links.length) {
    say(
      message(
        '"{name}": {n, plural, one {# sentence link} other {# sentence links}} skipped (a sentence it joins is not in this document)',
        { name, n: links.length - kept.length },
      ),
    );
  }
  if (!kept.length) return;
  const ends = spanLayerOf(targets.sentenceLayerId, linkLayers.ends.id);
  const endOf = new Map();
  for (const sentence of new Set(kept.flatMap((l) => [l.source, l.target]))) {
    // Core takes a span's value as a required key: an end holds none.
    const span = { id: mint(), tokens: [maps.token.get(sentence)], value: null };
    ends.spans.push(span);
    endOf.set(sentence, span.id);
  }
  const relations = kept.map((l) => {
    const relation = meta(
      {
        id: mint(),
        source: endOf.get(l.source),
        target: endOf.get(l.target),
        value: l.label ?? null,
      },
      l.metadata,
    );
    if (l.id != null) maps.relation.set(l.id, relation.id);
    return relation;
  });
  ends.relations.set(linkLayers.links.id, relations);
}

/**
 * The lexicon links: inline ones from the tree, then the extras section, in
 * the order the archive says the project held them (among two on one token
 * the editor shows the last).
 */
function planLinks({ docData, maps, itemIdMap, say, mint, meta }) {
  const name = docData.name;
  const specs = [];
  const add = (ref, oldTokenIds) => {
    if (!ref) return;
    const itemId = itemIdMap.get(ref.itemId);
    const tokenIds = oldTokenIds.map((x) => maps.token.get(x)).filter(Boolean);
    if (!itemId || tokenIds.length !== oldTokenIds.length) {
      say(
        !itemId
          ? message('"{name}": a lexicon link was skipped (its entry is not in the archive)', {
              name,
            })
          : message('"{name}": a lexicon link was skipped (its words are not in the archive)', {
              name,
            }),
      );
      return;
    }
    // An inlined link names itself `linkId`, one in the extras section `id`.
    specs.push({
      itemId,
      tokenIds,
      metadata: ref.metadata,
      order: ref.order ?? null,
      archiveId: ref.linkId ?? ref.id ?? null,
    });
  };
  for (const s of docData.sentences || []) {
    for (const w of s.words || []) {
      add(w.vocab, [w.id]);
      for (const m of w.morphemes || []) add(m.vocab, [m.id]);
    }
  }
  for (const extra of docData.extraVocabLinks || []) add(extra, extra.tokens || []);
  specs.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity));
  return specs.map((l) => {
    const link = meta({ id: mint(), vocabItem: l.itemId, tokens: l.tokenIds }, l.metadata);
    if (l.archiveId != null) maps.link.set(l.archiveId, link.id);
    return link;
  });
}

/**
 * The item metadata that refers to other things, as `[{id, metadata}]`
 * patches with every reference mapped onto the ids the import made:
 * `parent`, each Entry-typed field, and the `examples` list's {document,
 * token} pairs. A reference to something that did not survive is dropped,
 * and said.
 *
 * `metadata` is a patch (metadata ops) against the map the item was made
 * with (the archive's, plus this run's stamp), so a reference that did not
 * survive comes out as an explicit delete.
 */
export function planVocabRelink(vocabData, itemIdMap, docMaps, docIdMap = null) {
  const refFields = (vocabData.fields || []).filter((f) => f.type === 'item');
  // Any other value naming an entry or a document by its archive id is a
  // reference too (./references.js). The import's own stamp names the archive
  // entry on purpose, and is written afresh anyway.
  const lookup = (id) => itemIdMap.get(id) ?? docIdMap?.get(id);
  const stamp = new Set([NATIVE_ITEM_KEY]);
  const out = [];
  const dropped = [];
  for (const it of vocabData.items || []) {
    const newId = itemIdMap.get(it.id);
    const meta = it.metadata;
    if (!newId || !meta) continue;
    let next = { ...meta };
    let changed = false;
    if (typeof meta.parent === 'string') {
      const p = itemIdMap.get(meta.parent);
      if (p) next.parent = p;
      else {
        delete next.parent;
        delete next.senseOrder;
        dropped.push(message('{form}: parent', { form: it.form }));
      }
      changed = true;
    }
    for (const f of refFields) {
      const v = meta[f.name];
      if (v == null) continue;
      const ids = (Array.isArray(v) ? v : [v]).filter((x) => typeof x === 'string');
      const mapped = ids.map((x) => itemIdMap.get(x)).filter(Boolean);
      if (mapped.length !== ids.length) dropped.push(`${it.form}: ${f.name}`);
      if (mapped.length) next[f.name] = f.many ? mapped : mapped[0];
      else delete next[f.name];
      changed = true;
    }
    if (Array.isArray(meta.examples)) {
      const kept = [];
      for (const ex of meta.examples) {
        if (!ex || typeof ex.document !== 'string') {
          kept.push(ex);
          continue;
        }
        const doc = docMaps?.get(ex.document);
        const token = doc?.tokenIdMap.get(ex.token);
        if (doc && token) kept.push({ ...ex, document: doc.docId, token });
        else dropped.push(message('{form}: example', { form: it.form }));
      }
      if (kept.length) next.examples = kept;
      else delete next.examples;
      changed = true;
    }
    const rewritten = rewriteReferences(next, lookup, stamp);
    if (rewritten !== next) {
      next = rewritten;
      changed = true;
    }
    if (!changed) continue;
    const patch = metadataPatchTo(
      { ...meta, [NATIVE_ITEM_KEY]: it.id },
      { ...next, [NATIVE_ITEM_KEY]: it.id },
    );
    if (patch.length) out.push({ id: newId, metadata: patch });
  }
  return { patches: out, dropped };
}
