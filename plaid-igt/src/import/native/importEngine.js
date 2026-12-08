// Native archive import engine — rebuilds a project from a Plaid IGT JSON
// archive (docs/native-format.md), implementing the spec's re-import contract.
// Mirrors the FLEx engine's shape (../flex/importEngine.js): layer/vocab
// CREATION is the setup executor's job; this engine runs AFTER setup against
// the resolved project.
//
// Archive ids are correlation keys, never written: every created entity gets
// a fresh id and old→new maps thread references (vocab items ← links, tokens
// ← spans/links). Vocab items are created IN ARRAY ORDER — the archive
// contract that preserves the order entries spelled alike are numbered in.
//
// Other apps' layers ride along as plain Plaid data (./otherLayers.js): made
// once per project after setup, and filled per document once this app's own
// tokens and annotations exist.
//
// A metadata value that is exactly the archive id of something the archive
// carries — the document, its text, a token, an annotation, a relation or a
// lexicon link — is a reference to it, and is rewritten to the new id
// (./references.js, REFERENCE_KINDS).
//
// Vocab items are stamped with metadata.nativeImportId (the archive item id,
// at creation), as provenance back to the source archive, where their
// metadata has room for it.

import {
  IGNORED_TOKENS_KEY,
  PLAID_NAMESPACE,
  ROLES,
  cpLength,
  createdIds,
  entryForm,
  uuidv7,
} from '@larc-iu/plaid-client';
import { sameConfig } from '../../../../plaid-ui/src/domain/configCells.js';
import { documentProgress } from '../progress.js';
import { ImportCancelled } from '../stamps.js';
import { CHUNK, bulkInChunks } from '../../domain/bulk.js';
import { metadataPatchTo } from '@/domain/metadataPatch';
import { attributedBody } from './commentAttribution.js';
import { proposeEntryRole } from '../../domain/entryRole.js';
import { lexiconFieldChoices } from '../../domain/lexiconField.js';
import { tokenEdges } from './readArchive.js';
import {
  declareOtherLayerRules,
  hasOtherTokens,
  importOtherLayerData,
  noOtherLayers,
  remapIds,
  relinkOtherSettings,
  restoreOtherLayers,
} from './otherLayers.js';
import {
  archivedIds,
  documentReferences,
  relinkDocumentReferences,
  rewriteReferences,
} from './references.js';
import {
  IGT_NAMESPACE,
  TOKENIZE_NEW_TEXT_KEY,
  SHOW_MORPHEMES_KEY,
  findBaselineTextLayer,
  findWordTokenLayer,
  findMorphemeTokenLayer,
  readScope,
  orthographyKey,
} from '../../domain/igtConfig.js';
import { createDocumentShell, resolveIgtTargets, setupDataFor } from '../project.js';
import { NATIVE_ITEM_KEY, createEntriesOnce, writeVocabConfig } from '../lexicon.js';
import { humanizeError } from '@ui/lib/errors.js';
import { sameName } from '@ui/lib/nameKey.js';
import { convertedNote, prepareRecording } from '../../domain/media/playableRecording.js';
import { declareIgtRules, igtFields } from '../../domain/igtConstraints.js';
import { getIgtLayerInfo } from '../../domain/layerInfo.js';
import { notInForceText } from '../../components/projects/settings/refusedValues.js';
import { msg, t } from '@ui/lib/i18n.js';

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
  return setupDataFor({
    entryFields,
    projectName,
    orthographies: (schema.orthographies || []).map((o) => o.name),
    fields: manifestFields(manifest),
    // None here: the engine writes the archive's rule as it is stored, which
    // the wizard's shape would rewrite (it writes all three keys), and an
    // archive that names none leaves the project's alone.
    ignoredTokens: null,
    vocabularies: (manifest.vocabularies || []).map((v) => ({ id: `new-${v.id}`, name: v.name })),
    documentMetadata: (schema.documentMetadata || []).map((m) => m.name),
    // The archive's own service defaults are written as they were, or none.
    serviceFieldDefaults: false,
  });
}

/**
 * Resolve engine write targets from a set-up project. Throws when a layer or
 * field the archive needs is missing (setup incomplete).
 */
export function resolveNativeTargets(project, manifest) {
  return {
    ...resolveIgtTargets(project, manifestFields(manifest), {
      substrateOnly: !archiveHasIgt(manifest),
    }),
    // Annotation layers already reported as missing, so a corpus does not
    // carry the same warning once per annotation.
    skippedSpanLayers: new Set(),
    // Other apps' layers, filled in by restoreOtherLayers once per project.
    otherLayers: noOtherLayers(),
  };
}

// plaid-dict's namespace, and its address as plaid-dict reads it (trimmed).
const DICT_NAMESPACE = 'dict';
const dictSlug = (config) => {
  const slug = config?.[DICT_NAMESPACE]?.slug;
  return typeof slug === 'string' ? slug.trim() : '';
};

/**
 * The dictionary address `config` brings when another vocabulary the importer
 * can read already has it, or null.
 */
async function slugTakenElsewhere(client, vocabId, config) {
  const slug = dictSlug(config);
  if (!slug) return null;
  const all = await client.vocabLayers.list();
  return (all || []).some((v) => v.id !== vocabId && dictSlug(v.config) === slug) ? slug : null;
}

/**
 * Import one vocabulary's items IN ARRAY ORDER (the entry-numbering
 * contract). Returns Map<archiveItemId, newItemId>.
 */
export async function importVocabulary({
  client,
  vocabId,
  vocabData,
  layerIds = new Map(),
  onProgress,
  shouldStop,
  warnings = [],
}) {
  const check = () => {
    if (shouldStop?.()) throw new ImportCancelled();
  };

  // Field schema first, so the editor renders the columns from the start. A
  // field's `tagset` names one of the vocabulary's own tagsets, written next;
  // `lang` is a FLEx custom field's writing system, read back by the LIFT
  // export. Both only when the archive has them. Each written only where it
  // differs from what setup made (`writeVocabConfig`).
  const vocab = await client.vocabLayers.get(vocabId);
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
    await writeVocabConfig(client, vocab, IGT_NAMESPACE, 'fields', fields, () =>
      client.vocabLayers.setConfig(vocabId, IGT_NAMESPACE, 'fields', fields),
    );
  } else if (vocabData.fields === null) {
    // The archived vocabulary listed no fields, so the one setup made lists
    // none either.
    await writeVocabConfig(client, vocab, IGT_NAMESPACE, 'fields', undefined, () =>
      client.vocabLayers.deleteConfig(vocabId, IGT_NAMESPACE, 'fields'),
    );
  }
  // The tagsets go in whole, like the fields: setup seeds a Status list for
  // the Status field it seeds, and an archive whose fields replaced that
  // field must not leave its list behind governing nothing.
  if (vocabData.tagsets && Object.keys(vocabData.tagsets).length) {
    await writeVocabConfig(client, vocab, IGT_NAMESPACE, 'tagsets', vocabData.tagsets, () =>
      client.vocabLayers.setConfig(vocabId, IGT_NAMESPACE, 'tagsets', vocabData.tagsets),
    );
  } else if (vocabData.fields?.length || vocabData.fields === null) {
    await writeVocabConfig(client, vocab, IGT_NAMESPACE, 'tagsets', undefined, () =>
      client.vocabLayers.deleteConfig(vocabId, IGT_NAMESPACE, 'tagsets'),
    );
  }
  // Other apps' namespaces, verbatim (plaid-dict's publication record),
  // except a dictionary address another dictionary already has: two at one
  // address would show whichever the server lists first. The copy keeps the
  // rest of its record and has no address until one is picked on the
  // dictionary's setup screen, which checks (ruled 2026-09-27).
  const takenSlug = await slugTakenElsewhere(client, vocabId, vocabData.config);
  if (takenSlug) {
    warnings.push(
      t('"{name}": dictionary address /{address} is already in use. Imported with no address.', {
        name: vocabData.name,
        address: takenSlug,
      }),
    );
  }
  for (const [ns, keys] of Object.entries(vocabData.config || {})) {
    if (ns === IGT_NAMESPACE || !keys || typeof keys !== 'object') continue;
    for (const [key, archived] of Object.entries(keys)) {
      if (takenSlug && ns === DICT_NAMESPACE && key === 'slug') continue;
      const value = remapIds(archived, layerIds);
      await writeVocabConfig(client, vocab, ns, key, value, () =>
        client.vocabLayers.setConfig(vocabId, ns, key, value),
      );
    }
  }

  const itemIdMap = new Map();
  // An entry whose metadata is at the cap is made without the stamp.
  const fitsMark = (it) => fitsCap({ ...(it.metadata || {}), [NATIVE_ITEM_KEY]: it.id });
  // An entry form is stored without its affix or clitic markers, and markers
  // that name a type set it, an archive's as anyone's.
  const asStored = (it) => {
    const read = entryForm(it.metadata?.morphType ?? null, it.form);
    const metadata = { ...(it.metadata || {}) };
    if (read.morphType) metadata.morphType = read.morphType;
    return { form: read.form, metadata };
  };
  const stamped = (it) =>
    fitsMark(it) ? { ...asStored(it).metadata, [NATIVE_ITEM_KEY]: it.id } : asStored(it).metadata;
  await createEntriesOnce({
    client,
    vocabId,
    entries: (vocabData.items || []).map((it) => ({
      key: it.id,
      form: asStored(it).form,
      metadata: stamped(it),
    })),
    known: itemIdMap,
    check,
    onProgress: (done, total) =>
      onProgress?.({ phase: 'vocabulary', name: vocabData.name, done, total }),
  });

  // Entry comments.
  const comments = vocabData.comments || [];
  if (comments.length > 0) {
    check();
    await postArchivedComments({
      client,
      name: vocabData.name,
      comments,
      anchorFor: (anchor) => (anchor?.type === 'vocab-item' ? itemIdMap.get(anchor.id) : null),
      warnings,
      check,
    });
  }
  return itemIdMap;
}

/**
 * Post an archive's comments against the entities this import created.
 * Posted one at a time (there is no bulk comment endpoint) inside a batch.
 *
 * Anchors resolve through the same old→new maps the annotations used. What
 * cannot be preserved is authorship: the server stamps author and timestamps
 * from the caller and the clock, so every imported comment belongs to whoever
 * ran the import, and the original attribution survives only as the note
 * `attributedBody` puts at the top of the body.
 */
async function postArchivedComments({ client, name, comments, anchorFor, warnings, check }) {
  let unattributed = 0;
  const posts = [];
  for (const c of comments) {
    const entityId = anchorFor(c.anchor);
    if (!entityId) {
      warnings.push(
        t('"{name}": a comment was skipped (its {anchor} did not survive the import)', {
          name,
          anchor: anchorNoun(c.anchor?.type),
        }),
      );
      continue;
    }
    const { body: text, attributed } = attributedBody(c);
    if (!attributed) unattributed += 1;
    posts.push({
      entityType: c.anchor.type,
      entityId,
      body: text,
      anchorLabel: c.anchorLabel ?? null,
    });
  }
  if (unattributed > 0) {
    warnings.push(
      t(
        '"{name}": {n} comment(s) were too long to carry their original attribution, so they were imported unchanged.',
        { name, n: unattributed },
      ),
    );
  }
  for (let i = 0; i < posts.length; i += CHUNK) {
    check();
    await client.batched(async (b) => {
      for (const post of posts.slice(i, i + CHUNK)) {
        b.comments.create(post.entityType, post.entityId, post.body, {
          id: uuidv7(),
          ...(post.anchorLabel ? { anchorLabel: post.anchorLabel } : {}),
        });
      }
    });
  }
}

const anchorNoun = (type) => (type === 'vocab-item' ? 'entry' : (type ?? 'anchor'));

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

const maybeMetadata = (metadata) => (Object.keys(metadata).length ? { metadata } : {});
// A token's precedence as the archive holds it: written only when set, since
// an unset one is data too.
const maybePrecedence = (node) => (node.precedence != null ? { precedence: node.precedence } : {});

// Core refuses a metadata map holding more than this many keys, counted at
// every level of nesting (plaid.sql.metadata/max-metadata-key-count). An
// entry already at the cap has no room for the import's stamp.
const MAX_METADATA_KEYS = 500;
const keyCount = (v) => {
  if (Array.isArray(v)) return v.reduce((n, x) => n + keyCount(x), 0);
  if (v == null || typeof v !== 'object') return 0;
  return Object.values(v).reduce((n, x) => n + 1 + keyCount(x), 0);
};
const fitsCap = (metadata) => keyCount(metadata) <= MAX_METADATA_KEYS;

// The steps one document goes through, in order, so progress can report how
// far into a document it is and not just which document.
const DOCUMENT_STEPS = [
  msg('Creating document'),
  msg('Creating text'),
  msg('Creating sentences'),
  msg('Creating words'),
  msg('Creating morphemes'),
  msg('Creating segments'),
  msg('Creating annotations'),
  msg("Creating other apps' annotation"),
  msg('Linking lexicon'),
  msg('Restoring comments'),
  msg('Uploading media'),
];

/** Import one document end to end. Assumes it does not exist yet. */
async function importNativeDocument({
  client,
  projectId,
  targets,
  docData,
  itemIdMap,
  mediaBytes,
  mediaName,
  // In place of the bytes: an async function that reads the recording as a
  // File when its turn comes, so a project copy holds one recording at a time.
  // It is handed the run's stop check, for the pauses between its tries.
  loadMedia = null,
  index = 0,
  total = 1,
  onProgress,
  shouldStop,
  warnings = [],
  // Optional: archive document id -> {docId, tokenIdMap}, filled in for the
  // runner, which relinks the vocabularies' examples once every document is in.
  docMaps = null,
  // Archive document id -> the project's document, for every document made
  // so far: what a reference to a document resolves through.
  docIdMap = new Map(),
}) {
  const progress = documentProgress({
    onProgress,
    doc: docData.name,
    index,
    total,
    steps: DOCUMENT_STEPS,
  });
  const check = () => {
    if (shouldStop?.()) throw new ImportCancelled();
  };

  const body = docData.baseline?.body ?? '';
  const tokenIdMap = new Map(); // archive token id → new token id
  const spanIdMap = new Map(); // archive span id → new span id
  const relationIdMap = new Map(); // archive relation id → new relation id
  const textIdMap = new Map(); // archive text id → new text id
  const linkIdMap = new Map(); // archive vocab-link id → new link id
  let docId = null;
  // References in metadata, resolved through everything made so far, over the
  // six kinds of row a document owns (see REFERENCE_KINDS) and the entries of
  // the archive's vocabularies, which are all made before any document. This
  // document's own id is known from the moment the document row exists.
  const lookup = (id) =>
    tokenIdMap.get(id) ??
    spanIdMap.get(id) ??
    relationIdMap.get(id) ??
    textIdMap.get(id) ??
    linkIdMap.get(id) ??
    itemIdMap.get(id) ??
    (id === docData.id ? docId : docIdMap.get(id));
  const refs = documentReferences({ client, lookup, ahead: archivedIds(docData), check });

  const sentences = docData.sentences || [];
  const words = sentences.flatMap((s) => s.words || []);
  const orphansBy = (layer) => (docData.orphanTokens || []).filter((t) => t.layer === layer);
  // A layer's tokens go in CHUNK-sized requests, so no one request holds the
  // write lock for a whole long document (SCL5-1). The partition alone goes
  // whole: a partitioning layer refuses one made a piece at a time.
  const bulkTokens = async (specs, oldIds, { partition = false } = {}) => {
    if (!specs.length) return [];
    const send = (part) => client.tokens.bulkCreate(part);
    const ids =
      (await refs.create('token', specs, async (sent) =>
        partition ? createdIds(await send(sent)) : bulkInChunks(sent, check, send),
      )) ?? [];
    oldIds.forEach((oldId, i) => {
      if (oldId != null && ids[i]) tokenIdMap.set(oldId, ids[i]);
    });
    return ids;
  };

  // Orphan sentence tokens ride in the partition's own call — same layer, and
  // partitioning rejects later singles.
  const sentenceNodes = [...sentences, ...orphansBy('sentence')];
  let textMetadata = null;
  const docMetadata = docData.metadata || {};
  const shell = await createDocumentShell({
    client,
    projectId,
    targets,
    name: docData.name,
    metadata: rewriteReferences(docMetadata, (ref) => itemIdMap.get(ref) ?? docIdMap.get(ref)),
    body,
    // where the tokens begin and end, so the server composes the body as it
    // was read (a character a token edge falls inside stays decomposed)
    tokenEdges: body === body.normalize('NFC') ? null : [...tokenEdges(docData, cpLength(body))],
    // A text the archive names is made even when its body is empty: it may
    // hold metadata and comments of its own.
    keepEmptyText: docData.baseline?.textId != null,
    sentences: sentenceNodes.map((s) => ({
      begin: s.begin,
      end: s.end,
      precedence: s.precedence,
      metadata: { ...(s.metadata || {}) },
    })),
    textMetadata: () => (textMetadata = refs.prepare(docData.baseline?.metadata || {})).metadata,
    onDocument: async (id) => {
      docId = id;
      if (docMaps && docData.id != null) docMaps.set(docData.id, { docId: id, tokenIdMap });
    },
    onText: (id) => {
      if (docData.baseline?.textId != null) textIdMap.set(docData.baseline.textId, id);
      if (textMetadata?.later) refs.remember('text', id, textMetadata.metadata);
    },
    createTokens: (specs) =>
      bulkTokens(
        specs,
        sentenceNodes.map((s) => s.id),
        { partition: true },
      ),
    progress,
    check,
  });
  const textId = shell.textId; // for comments anchored to the text itself
  if (textId) {
    check();
    progress(msg('Creating words'));
    const wordNodes = [
      ...words.map((w) => ({ spec: wordMetadata(w), node: w })),
      ...orphansBy('word').map((t) => ({ spec: { ...(t.metadata || {}) }, node: t })),
    ];
    await bulkTokens(
      wordNodes.map(({ spec, node }) => ({
        tokenLayerId: targets.wordLayerId,
        text: textId,
        begin: node.begin,
        end: node.end,
        ...maybePrecedence(node),
        ...maybeMetadata(spec),
      })),
      wordNodes.map(({ node }) => node.id),
    );

    check();
    progress(msg('Creating morphemes'));
    const morphemeNodes = [
      ...words
        .flatMap((w) => w.morphemes || [])
        .map((m) => ({ spec: morphemeMetadata(m), node: m })),
      ...orphansBy('morpheme').map((t) => ({ spec: { ...(t.metadata || {}) }, node: t })),
    ];
    await bulkTokens(
      morphemeNodes.map(({ spec, node }) => ({
        tokenLayerId: targets.morphemeLayerId,
        text: textId,
        begin: node.begin,
        end: node.end,
        ...maybePrecedence(node),
        ...maybeMetadata(spec),
      })),
      morphemeNodes.map(({ node }) => node.id),
    );

    // Time alignment, with times folded back into metadata.
    const alignment = docData.alignment || [];
    if (alignment.length) {
      check();
      if (targets.alignmentLayerId) {
        progress(msg('Creating segments'));
        await bulkTokens(
          alignment.map((a) => ({
            tokenLayerId: targets.alignmentLayerId,
            text: textId,
            begin: a.begin,
            end: a.end,
            ...maybePrecedence(a),
            // Only the times the segment has: one not timed yet has neither.
            ...maybeMetadata({
              ...('timeBegin' in a ? { timeBegin: a.timeBegin } : {}),
              ...('timeEnd' in a ? { timeEnd: a.timeEnd } : {}),
              ...(a.metadata || {}),
            }),
          })),
          alignment.map((a) => a.id),
        );
      } else {
        warnings.push(
          t(
            '"{name}": {n, plural, one {# time-aligned segment} other {# time-aligned segments}} skipped. This project is not set up for time alignment.',
            { name: docData.name, n: alignment.length },
          ),
        );
      }
    }

    // Annotation spans: gather field entries across the tree, DEDUPED BY SPAN
    // ID (entries sharing an id denote one span over the union of tokens),
    // then the extraSpans section. Token references map old → new. An
    // extraSpans record sharing an id with a tree field entry is AUTHORITATIVE
    // (per the spec): it carries the span's full token list — e.g. a span
    // reaching an orphan token — so the tree entries for that id are skipped.
    check();
    progress(msg('Creating annotations'));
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
          layerKey: `${scope}:${fieldName}`,
          tokens: [],
          value: entry.value ?? null,
          metadata: entry.metadata,
        };
        spansById.set(key, agg);
      }
      agg.tokens.push(oldTokenId);
    };
    for (const s of sentences) {
      for (const [name, entry] of Object.entries(s.fields || {}))
        addEntry('Sentence', name, entry, s.id);
      for (const w of s.words || []) {
        for (const [name, entry] of Object.entries(w.fields || {}))
          addEntry('Word', name, entry, w.id);
        for (const m of w.morphemes || []) {
          for (const [name, entry] of Object.entries(m.fields || {}))
            addEntry('Morpheme', name, entry, m.id);
        }
      }
    }
    // `archiveId` is carried alongside each spec purely so comments anchored to
    // a span can be reattached after the bulk create returns its new ids. It is
    // null for a tree entry that had no id of its own.
    const spanSpecs = [];
    // Where a span goes. A layer with no IGT scope is another app's, or one a
    // service put on the segments, and setup never makes one (it builds
    // fields from the archive's scoped field schema): every one the archive
    // describes is made up front by `restoreOtherLayers`, once per project,
    // and found here by its ARCHIVE id rather than by name, since two layers
    // may share a name. A span whose layer the archive does not describe has
    // nowhere to go and is reported. An archive this app wrote always carries
    // the id.
    const spanLayerFor = (scope, name, archiveLayerId = null) => {
      const restored =
        archiveLayerId == null ? null : targets.otherLayers.spanLayers.get(archiveLayerId);
      if (restored) return restored;
      return targets.spanLayerByScopeName.get(`${scope}:${name}`) ?? null;
    };
    const resolveSpan = async (
      scope,
      name,
      tokens,
      value,
      metadata,
      label,
      archiveId = null,
      order = null,
      archiveLayerId = null,
    ) => {
      const tokenIds = tokens.map((t) => tokenIdMap.get(t)).filter(Boolean);
      if (tokenIds.length !== tokens.length) {
        warnings.push(
          t('"{name}": a "{field}" value was skipped (what it annotates is not in the archive)', {
            name: docData.name,
            field: name,
          }),
        );
        return;
      }
      const spanLayerId = spanLayerFor(scope, name, archiveLayerId);
      if (!spanLayerId) {
        const key = `${scope}:${name}`;
        if (!targets.skippedSpanLayers.has(key)) {
          targets.skippedSpanLayers.add(key);
          warnings.push(
            t('Field "{field}" skipped (the archive does not describe it)', { field: name }),
          );
        }
        return;
      }
      spanSpecs.push({
        spanLayerId,
        tokens: tokenIds,
        value,
        ...(metadata ? { metadata } : {}),
        archiveId,
        order,
      });
    };
    for (const agg of spansById.values()) {
      // A tree entry that carried its own span id correlates back; one keyed
      // by scope:field:token was synthesized here and has no archive id.
      const [scope, name] = [agg.scope, agg.fieldName];
      await resolveSpan(
        scope,
        name,
        agg.tokens,
        agg.value,
        agg.metadata,
        agg.layerKey,
        agg.id,
        agg.order,
      );
    }
    for (const extra of docData.extraSpans || []) {
      await resolveSpan(
        extra.layer?.scope ?? null,
        extra.layer?.name,
        extra.tokens || [],
        extra.value ?? null,
        extra.metadata,
        `${extra.layer?.name} (extra)`,
        extra.id ?? null,
        extra.order ?? null,
        extra.layer?.id ?? null,
      );
    }
    // Created in the order the archive says the project held them, so the one
    // the editor shows among several on a token is the one it showed there.
    // Server order is insertion order, which is the order of these calls.
    spanSpecs.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity));
    // The bulk endpoint requires all spans in one call to share a layer.
    const byLayer = new Map();
    for (const s of spanSpecs) {
      if (!byLayer.has(s.spanLayerId)) byLayer.set(s.spanLayerId, []);
      byLayer.get(s.spanLayerId).push(s);
    }
    for (const specs of byLayer.values()) {
      for (let i = 0; i < specs.length; i += CHUNK) {
        check();
        const chunk = specs.slice(i, i + CHUNK);
        const ids = await refs.create(
          'span',
          chunk.map(({ archiveId: _archiveId, ...spec }) => spec),
          async (sent) => createdIds(await client.spans.bulkCreate(sent)),
        );
        chunk.forEach((spec, j) => {
          if (spec.archiveId != null && ids?.[j]) spanIdMap.set(spec.archiveId, ids[j]);
        });
      }
    }

    // Other apps' tokens, annotations and relations, now that every token and
    // annotation of this app's that a relation may join exists. Before the
    // lexicon links, since a link may be on one of those tokens.
    if (docData.otherLayers) {
      check();
      progress(msg("Creating other apps' annotation"));
      await importOtherLayerData({
        client,
        docData,
        textId,
        restored: targets.otherLayers,
        tokenIdMap,
        spanIdMap,
        relationIdMap,
        refs,
        warnings,
        check,
      });
    }

    // Vocab links: inline refs from the tree + the extras section. Link
    // metadata (provenance) rides verbatim.
    progress(msg('Linking lexicon'));
    const linkSpecs = [];
    const addLink = (ref, oldTokenIds) => {
      if (!ref) return;
      const order = ref.order ?? null;
      const itemId = itemIdMap.get(ref.itemId);
      const tokenIds = oldTokenIds.map((t) => tokenIdMap.get(t)).filter(Boolean);
      if (!itemId || tokenIds.length !== oldTokenIds.length) {
        warnings.push(
          !itemId
            ? t('"{name}": a lexicon link was skipped (its entry is not in the archive)', {
                name: docData.name,
              })
            : t('"{name}": a lexicon link was skipped (its words are not in the archive)', {
                name: docData.name,
              }),
        );
        return;
      }
      // An inlined link names itself `linkId`, one in the extras section `id`.
      linkSpecs.push({
        itemId,
        tokenIds,
        metadata: ref.metadata,
        order,
        archiveId: ref.linkId ?? ref.id ?? null,
      });
    };
    for (const s of sentences) {
      for (const w of s.words || []) {
        addLink(w.vocab, [w.id]);
        for (const m of w.morphemes || []) addLink(m.vocab, [m.id]);
      }
    }
    for (const extra of docData.extraVocabLinks || []) {
      addLink(extra, extra.tokens || []);
    }
    // Same as the spans: among two links on one token the editor shows the
    // last, so the order they are made in is what a person sees.
    linkSpecs.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity));
    for (let i = 0; i < linkSpecs.length; i += CHUNK) {
      check();
      const chunk = linkSpecs.slice(i, i + CHUNK);
      const ids = await refs.create(
        'link',
        chunk.map((l) => ({ vocabItem: l.itemId, tokens: l.tokenIds, metadata: l.metadata })),
        async (sent) => createdIds(await client.vocabLinks.bulkCreate(sent)),
      );
      chunk.forEach((l, j) => {
        if (l.archiveId != null && ids?.[j]) linkIdMap.set(l.archiveId, ids[j]);
      });
    }
  } else if (hasOtherTokens(docData)) {
    // Tokens need a text to sit on, and a document with an empty baseline gets
    // none.
    warnings.push(
      t('"{name}": tokens from another app skipped (the document has no text)', {
        name: docData.name,
      }),
    );
  }

  // What names something this document made after it, now that all of it
  // exists.
  await refs.settle();

  // Comments.
  const comments = docData.comments || [];
  if (comments.length > 0) {
    check();
    progress(msg('Restoring comments'));
    await postArchivedComments({
      client,
      name: docData.name,
      comments,
      anchorFor: (anchor) => {
        switch (anchor?.type) {
          case 'document':
            return docId;
          case 'text':
            return textId;
          case 'token':
            return tokenIdMap.get(anchor.id);
          case 'span':
            return spanIdMap.get(anchor.id);
          case 'relation':
            return relationIdMap.get(anchor.id);
          default:
            return null;
        }
      },
      warnings,
      check,
    });
  }

  // Media, from the archive bytes.
  if (mediaBytes || loadMedia) {
    check();
    progress(msg('Uploading media'));
    let file = null;
    if (loadMedia) {
      try {
        file = await loadMedia(check);
        check();
      } catch (err) {
        if (err instanceof ImportCancelled) throw err;
        warnings.push(
          t('"{name}": the recording could not be read from the original project. {reason}', {
            name: docData.name,
            reason: humanizeError(err),
          }),
        );
      }
    } else {
      file = new File([mediaBytes], mediaName || 'media');
    }
    if (file) {
      try {
        // An ADPCM WAV goes up as PCM, and one no browser plays not at all.
        const ready = await prepareRecording(file);
        if (ready.refused) {
          warnings.push(
            t('"{name}": {reason} Not uploaded.', { name: docData.name, reason: ready.refused }),
          );
        } else {
          if (ready.convertedFrom) {
            warnings.push(convertedNote([{ name: ready.file.name, from: ready.convertedFrom }]));
          }
          await client.documents.uploadMedia(docId, ready.file);
        }
      } catch (err) {
        warnings.push(
          t(
            '"{name}": media upload failed. {reason} Upload the recording on the document\'s Media tab.',
            {
              name: docData.name,
              reason: humanizeError(err),
            },
          ),
        );
      }
    }
  }

  // The metadata goes again whole, now that what it names in the document
  // itself exists. From here on another document's reference to it resolves.
  await client.documents.setMetadata(docId, rewriteReferences(docMetadata, lookup));
  if (docData.id != null) docIdMap.set(docData.id, docId);
  return docId;
}

/**
 * Run a full archive import against a set-up project. Returns
 * { imported, warnings }.
 */
// The whole import is ONE logical operation in the audit log (vocabulary +
// every document); each write keeps its own description underneath.
export async function runNativeImport(args) {
  // i18n-ignore: an audit label, stored on the server
  return args.client.withOperation('Import Plaid IGT archive', () => runNativeImportImpl(args), {
    kind: 'import',
    ref: 'format:native',
  });
}

// A vocabulary field's role: what the archive records, none (null) included.
// A record without the key, from an archive made before roles, is given the
// one its name proposes, since the import makes the field.
const entryRoleOf = (f) => (f.role !== undefined ? f.role : proposeEntryRole(f.name));

/**
 * Archive layer id -> this project's id for the layers setup made or the
 * project already holds: this app's own text and token layers, its fields
 * (by scope and name) and the vocabularies (by name). Other apps' layers are
 * added by restoreOtherLayers as it makes them.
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
    const target = (project.vocabs || []).find((v) => sameName(v.name, vocab.name));
    if (vocab.data?.id && target) ids.set(vocab.data.id, target.id);
  }
  return ids;
}

async function runNativeImportImpl({ client, projectId, archive, onProgress, shouldStop }) {
  const project = await client.projects.get(projectId);
  const targets = resolveNativeTargets(project, archive.manifest);
  const warnings = [];

  const schema = archive.manifest.schema || {};
  // Igt's own settings, fields and rules, only for a project that had them.
  const igt = archiveHasIgt(archive.manifest);
  const tokenLayers = findBaselineTextLayer(project.textLayers || [])?.tokenLayers;
  const words = findWordTokenLayer(tokenLayers);
  // "Tokenize new text" is on unless the word layer says false.
  if (igt && schema.tokenizeNewText === false && words) {
    await client.tokenLayers.setConfig(words.id, IGT_NAMESPACE, TOKENIZE_NEW_TEXT_KEY, false);
  }
  // Morphemes show in Analyze unless the morpheme layer says false.
  const morphemes = findMorphemeTokenLayer(tokenLayers);
  if (igt && schema.showMorphemes === false && morphemes) {
    await client.tokenLayers.setConfig(morphemes.id, IGT_NAMESPACE, SHOW_MORPHEMES_KEY, false);
  }
  // The ignored-tokens rule exactly as the archive stores it, keys and all.
  const ignored = schema.ignoredTokens;
  if (
    ignored != null &&
    words &&
    !sameConfig(words.config?.[PLAID_NAMESPACE]?.[IGNORED_TOKENS_KEY], ignored)
  ) {
    await client.tokenLayers.setConfig(words.id, PLAID_NAMESPACE, IGNORED_TOKENS_KEY, ignored);
  }

  // The project's annotation manual. A failure here warns instead of stopping
  // the import: an annotation manual is worth having and is not worth losing a
  // corpus over.
  for (const g of (archive.manifest.guidelines || []).filter((x) => x?.title)) {
    try {
      await client.guidelines.create(projectId, g.title, {
        body: g.body || '',
        pinned: !!g.pinned,
        id: uuidv7(),
      });
    } catch (err) {
      warnings.push(
        t('Guideline "{title}" could not be created: {reason}', {
          title: g.title,
          reason: humanizeError(err),
        }),
      );
    }
  }

  // Point each field back at its tagset. Setup created the fields; the
  // reference lives on the span layer, which the wizard knows nothing about.
  const spanLayerByScopeName = new Map();
  for (const tl of findBaselineTextLayer(project.textLayers || [])?.tokenLayers || []) {
    for (const sl of tl.spanLayers || []) {
      spanLayerByScopeName.set(`${readScope(sl.config)}:${sl.name}`, sl);
    }
  }
  for (const [scopeKey, scope] of [
    ['sentence', 'Sentence'],
    ['word', 'Word'],
    ['morpheme', 'Morpheme'],
  ]) {
    for (const field of schema.fields?.[scopeKey] || []) {
      if (!field.tagset) continue;
      const layer = spanLayerByScopeName.get(`${scope}:${field.name}`);
      if (!layer) continue;
      await client.spanLayers.setConfig(layer.id, IGT_NAMESPACE, 'tagset', field.tagset);
    }
  }

  // The archive is the project as it was, and a field out of force there may
  // hold two annotations on one unit. The fields' rules setup declared are
  // taken off while the documents go in, so those go in as they were, and
  // `declareRulesAtEnd` puts back what the data allows.
  for (const sl of igtFields(getIgtLayerInfo(project))) {
    const stored = sl.constraints?.[IGT_NAMESPACE];
    if (!stored?.length) continue;
    await client.spanLayers.setConstraints(sl.id, IGT_NAMESPACE, [], undefined, {
      expected: stored,
    });
  }

  // Other apps' settings and layers, once for the whole project, before any
  // document needs them. Settings are written with every archive layer id in
  // them pointed at the layer that stands for it here.
  targets.otherLayers = await restoreOtherLayers({
    client,
    projectId,
    project,
    manifest: archive.manifest,
    layerIds: knownLayerIds(archive, project, targets),
    warnings,
    check: () => {
      if (shouldStop?.()) throw new ImportCancelled();
    },
  });
  const layerIds = targets.otherLayers.ids;

  // Stored app config the setup wizard doesn't cover, written verbatim but for
  // the layer ids in it. The wizard does create documentMetadata, but only as
  // `{name}` rows, so the archive's version is written over it to bring each
  // field's tagset back.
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
      await client.projects.setConfig(projectId, IGT_NAMESPACE, key, remapIds(value, layerIds));
    }
  }

  await restoreLayerNamesAndOrder({
    client,
    projectId,
    project,
    manifest: archive.manifest,
    targets,
  });

  // Vocabularies: archive vocab → the same-named project vocab created by
  // setup. Item maps merge (item ids are unique across vocabularies).
  const projectVocabs = project.vocabs || [];
  const itemIdMap = new Map();
  for (const vocab of archive.vocabularies) {
    if (shouldStop?.()) throw new ImportCancelled();
    const target = projectVocabs.find((v) => sameName(v.name, vocab.name));
    if (!target) {
      warnings.push(
        t('Vocabulary "{name}" is not in the project. Its entries were skipped.', {
          name: vocab.name,
        }),
      );
      continue;
    }
    const map = await importVocabulary({
      client,
      vocabId: target.id,
      vocabData: vocab.data,
      layerIds,
      onProgress,
      shouldStop,
      warnings,
    });
    for (const [oldId, newId] of map) itemIdMap.set(oldId, newId);
  }

  const docMaps = new Map(); // archive document id → {docId, tokenIdMap}
  const results = { imported: 0 };
  // The documents a reference can already be resolved to. Each one this run
  // makes joins them.
  const docIdMap = new Map();
  for (let i = 0; i < archive.documents.length; i += 1) {
    if (shouldStop?.()) throw new ImportCancelled();
    const doc = archive.documents[i];
    onProgress?.({
      phase: 'document',
      doc: doc.name,
      index: i,
      total: archive.documents.length,
      step: msg('Starting'),
    });
    await importNativeDocument({
      client,
      projectId,
      targets,
      docData: doc.data,
      itemIdMap,
      docMaps,
      docIdMap,
      mediaBytes: doc.mediaBytes,
      mediaName: doc.mediaFile ? doc.mediaFile.split('/').at(-1) : null,
      loadMedia: doc.loadMedia ?? null,
      index: i,
      total: archive.documents.length,
      onProgress,
      shouldStop,
      warnings,
    });
    results.imported += 1;
  }
  // What names a document made after the one naming it, now that every
  // document is in.
  await relinkDocumentReferences({
    client,
    documents: archive.documents.map((d) => d.data),
    docIdMap,
    check: () => {
      if (shouldStop?.()) throw new ImportCancelled();
    },
  });
  // And what another app's project settings name: a document or an entry,
  // which did not exist when those settings were written.
  if (shouldStop?.()) throw new ImportCancelled();
  await relinkOtherSettings({
    client,
    projectId,
    manifest: archive.manifest,
    layerIds,
    ids: new Map([...docIdMap, ...itemIdMap]),
  });

  // Last: the structure a vocabulary keeps in item metadata (parents, Entry
  // fields, examples) names ids from the archive, so it is
  // rewritten through the maps now that every item, document and token
  // exists.
  for (const vocab of archive.vocabularies) {
    if (shouldStop?.()) throw new ImportCancelled();
    await relinkVocabStructure({
      client,
      vocabData: vocab.data,
      itemIdMap,
      docMaps,
      docIdMap,
      warnings,
      shouldStop,
    });
  }
  // Other apps' layer rules, declared again once every document is in, so
  // their layers hold the rules the archived project's did.
  if (shouldStop?.()) throw new ImportCancelled();
  await declareOtherLayerRules({ client, restored: targets.otherLayers, warnings });
  if (igt) await declareRulesAtEnd({ client, projectId, warnings });
  onProgress?.({ phase: 'done', ...results });
  return { ...results, warnings };
}

/**
 * Declare this app's layer rules on the project as it now stands, as setup's
 * step 9b does and through the same function. Setup ran before the archive's
 * tagsets and each field's reference to one were written, so a closed
 * tagset's list goes in force here, once every document is in (the import's
 * own values are exempt from it), and the fields' own rules, taken off while
 * the documents went in, come back. Nothing is repaired: a list the stored
 * values still break, or one annotation a unit where a unit holds two, is
 * left out and named in a warning, as is a declaration the server refuses.
 */
async function declareRulesAtEnd({ client, projectId, warnings = [] }) {
  try {
    // No annotation is changed: two annotations the archive holds on a unit
    // stay, and their field is named.
    const { notInForce } = await declareIgtRules(client, projectId, { repair: false });
    warnings.push(...notInForce.map((f) => notInForceText([f])));
  } catch (err) {
    warnings.push(t('The annotation rules were not set: {reason}', { reason: humanizeError(err) }));
  }
}

/**
 * Name this app's layers as the archive does and put the baseline's token
 * layers in the archive's order. Setup names the layers it makes itself and
 * other apps' layers are made after them, so a project another app set up
 * first would otherwise come back with its layers renamed and reordered.
 */
export async function restoreLayerNamesAndOrder({ client, projectId, project, manifest, targets }) {
  const names = manifest.layers?.names || {};
  const textLayer = findBaselineTextLayer(project.textLayers || []);
  const tokenLayers = textLayer?.tokenLayers || [];
  const byId = new Map(tokenLayers.map((tl) => [tl.id, tl]));
  const idOfRole = {
    [ROLES.SENTENCE]: targets.sentenceLayerId,
    [ROLES.WORD]: targets.wordLayerId,
    [ROLES.MORPHEME]: targets.morphemeLayerId,
    [ROLES.TIME_ALIGNMENT]: targets.alignmentLayerId,
  };
  if (textLayer && names.baselineText && textLayer.name !== names.baselineText) {
    await client.textLayers.update(textLayer.id, names.baselineText);
  }
  for (const [key, role] of [
    ['sentence', ROLES.SENTENCE],
    ['word', ROLES.WORD],
    ['morpheme', ROLES.MORPHEME],
    ['timeAlignment', ROLES.TIME_ALIGNMENT],
  ]) {
    const layer = byId.get(idOfRole[role]);
    if (layer && names[key] && layer.name !== names[key]) {
      await client.tokenLayers.update(layer.id, names[key]);
    }
  }

  const wanted = (manifest.layers?.tokenLayerOrder || [])
    .map((row) =>
      row.role != null ? idOfRole[row.role] : targets.otherLayers.tokenLayers.get(row.id)?.id,
    )
    .filter((id) => id != null);
  if (wanted.length < 2) return;
  // Other apps' layers were made after `project` was read.
  const fresh = await client.projects.get(projectId);
  const current = (findBaselineTextLayer(fresh.textLayers || [])?.tokenLayers || []).map(
    (tl) => tl.id,
  );
  const order = [...new Set(wanted)].filter((id) => current.includes(id));
  order.push(...current.filter((id) => !order.includes(id)));
  // Each layer is moved up past the ones the archive puts after it.
  for (let i = 0; i < order.length; i += 1) {
    for (let j = current.indexOf(order[i]); j > i; j -= 1) {
      await client.tokenLayers.shift(order[i], 'up');
      [current[j - 1], current[j]] = [current[j], current[j - 1]];
    }
  }
}

/**
 * The item metadata that refers to other things, as `[{id, metadata}]` bulk-
 * update entries with every reference mapped onto the ids the import made:
 * `parent`, each Entry-typed field, and the `examples` list's {document, token}
 * pairs. A reference to something that did not survive is dropped, and said.
 *
 * `metadata` is a PATCH against the map the item was created with (the
 * archive's, plus this run's stamp — see the create above), so a reference that
 * did not survive comes out as an explicit null, which is how a key is deleted.
 */
export function planVocabRelink(vocabData, itemIdMap, docMaps, docIdMap = null) {
  const refFields = (vocabData.fields || []).filter((f) => f.type === 'item');
  // Any other value naming an entry or a document by its archive id is a
  // reference too (./references.js). The import's own stamp names the archive
  // entry on purpose, and is written afresh below anyway.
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
        dropped.push(t('{form}: parent', { form: it.form }));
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
        else dropped.push(t('{form}: example', { form: it.form }));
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
    // `meta` is the ARCHIVE's copy, which carries no stamp of this run (and may
    // carry the stale one of the run that produced the archive), while the item
    // was created with that copy plus this run's stamp. Both sides carry the
    // stamp, so the diff never touches it.
    if (!changed) continue;
    const patch = metadataPatchTo(
      { ...meta, [NATIVE_ITEM_KEY]: it.id },
      { ...next, [NATIVE_ITEM_KEY]: it.id },
    );
    if (patch.length) out.push({ id: newId, metadata: patch });
  }
  return { patches: out, dropped };
}

async function relinkVocabStructure({
  client,
  vocabData,
  itemIdMap,
  docMaps,
  docIdMap,
  warnings,
  shouldStop,
}) {
  const { patches, dropped } = planVocabRelink(vocabData, itemIdMap, docMaps, docIdMap);
  // One bulk update per chunk, not a batch of one write per entry: a batch
  // re-dispatches the whole REST stack per op inside the held write lock, and an
  // archive's lexicon has as many of these as it has cross-references.
  for (let i = 0; i < patches.length; i += CHUNK) {
    if (shouldStop?.()) throw new ImportCancelled();
    await client.vocabItems.bulkUpdate(patches.slice(i, i + CHUNK));
  }
  if (dropped.length) {
    warnings.push(
      t(
        '"{name}": {n, plural, one {# reference pointed at something not in the archive and was dropped} other {# references pointed at something not in the archive and were dropped}} ({examples})',
        {
          name: vocabData.name,
          n: dropped.length,
          examples: `${dropped.slice(0, 5).join('; ')}${dropped.length > 5 ? '; …' : ''}`,
        },
      ),
    );
  }
}
