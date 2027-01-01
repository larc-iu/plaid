// The native "Plaid IGT JSON" format (formatVersion 1) — a lossless archive of
// an IGT project in IGT terms: sentences > words > morphemes, fields by scope,
// orthographies, lexicon links, time alignment, provenance, and the comments
// left on any of it (the only export target that carries those). Designed so a
// future importer can rebuild the project (ids are correlation keys, offsets
// are code points, vocab item order is contractual); see docs/native-format.md
// for the full specification.
//
// Pure functions — no client, no Date (timestamps passed in). The document
// serializer walks IgtDocument's derived view for the tree but reaches into
// `.raw` for everything the derived view drops:
//   (a) document metadata beyond the configured fields
//   (b) multi-token vocab links + second links on an already-linked token
//   (f) tokens outside every sentence extent
//   (g) duplicate spans per layer+token beyond the first
// Span entries carry their ids so provenance metadata rides along and so a
// span covering several tokens (which appears once per token in the tree) is
// recognizable as ONE span.
//
// Other Plaid apps sharing the project are carried too, without this app
// knowing anything about them: every layer on the baseline text layer that it
// does not own, with its config, tokens, spans and relations, as plain Plaid
// data (`otherLayers`, see domain/otherLayers.js).

import {
  findBaselineTextLayer,
  findWordTokenLayer,
  findSentenceTokenLayer,
  findMorphemeTokenLayer,
  findAlignmentTokenLayer,
  readScope,
  readOrthographies,
  readIgnoredTokens,
  readTokenizeNewText,
  readShowMorphemes,
  readDocumentMetadata,
  IGT_NAMESPACE,
  readVocabFields,
  readFieldLang,
  readLexiconField,
  readSentenceRole,
  readTranslationLanguage,
  readInList,
  readInitialized,
  orthographyKey,
  TRAINED_MODELS_KEY,
  TRAINED_MODELS_SPLIT_KEY,
  TRAINED_MODELS_SIDES,
} from '../domain/igtConfig.js';
import { ROLES } from '../../client/roles.js';
import { message } from '../../messages.js';
import { readTagsetName } from '../domain/tagsets.js';
import {
  UNCARRIED_PLAID_KEYS,
  configWithout,
  constraintsWithout,
  otherTokenLayers,
  ownTokenLayers,
  parentsFirst,
  withConstraints,
  withoutPlaidKeys,
} from '../domain/otherLayers.js';
import { byCodePoint } from '../view/order.js';
import { discoverExportLayers } from './exportLayers.js';
import {
  findSentenceLinkLayers,
  isSentenceLinkLayer,
  linkLabelsOf,
} from '../domain/sentenceLinks.js';
import { IMPORT_STAMP_KEYS } from '../import/stamps.js';
import { NATIVE_ITEM_KEY } from '../import/lexicon.js';

export const NATIVE_FORMAT_VERSION = 1;
const NATIVE_FORMAT_NAME = 'plaid-igt';

const nonEmpty = (obj) => obj != null && Object.keys(obj).length > 0;

// Attach `metadata` only when non-empty ("absent = empty" per the spec).
const withMetadata = (node, metadata) => (nonEmpty(metadata) ? { ...node, metadata } : node);

// See the note where this is used, on vocabulary items.
const IMPORT_KEYS = [NATIVE_ITEM_KEY];
const withoutImportKeys = (metadata) => {
  if (!metadata || !IMPORT_KEYS.some((k) => k in metadata)) return metadata;
  const out = { ...metadata };
  for (const k of IMPORT_KEYS) delete out[k];
  return out;
};

const withoutStampKeys = (metadata) => {
  const out = { ...(metadata || {}) };
  for (const k of IMPORT_STAMP_KEYS) delete out[k];
  return out;
};

// ---- project.json -----------------------------------------------------------

const igtLayers = (project) => {
  const textLayer = findBaselineTextLayer(project?.textLayers || []);
  const tokenLayers = textLayer?.tokenLayers || [];
  return {
    textLayer,
    wordLayer: findWordTokenLayer(tokenLayers),
    sentenceLayer: findSentenceTokenLayer(tokenLayers),
    morphemeLayer: findMorphemeTokenLayer(tokenLayers),
    alignmentLayer: findAlignmentTokenLayer(tokenLayers),
  };
};

/**
 * The archive manifest + IGT schema. `documents` / `vocabularies` are the
 * caller-assembled manifest rows ({id, name, file, mediaFile?}).
 *
 * `guidelines` is the project's annotation manual, inline rather than in files
 * of its own: there are a handful, each capped at 20000 characters, and
 * nothing in the archive refers to one by id.
 *
 * `files` are the project's files that are no document's recording, as
 * manifest rows ({id, name, type, file}). The key is left out when there are
 * none.
 */
export function buildProjectFile({
  project,
  documents,
  vocabularies,
  guidelines = [],
  files = [],
  asOf = null,
  exportedAt,
}) {
  const { textLayer, wordLayer, sentenceLayer, morphemeLayer, alignmentLayer } = igtLayers(project);
  const fields = discoverExportLayers(project);
  // The sentence-link layers are not fields: their labels go in
  // `schema.sentenceLinks` and the links in each document's `sentenceLinks`.
  const allSpanLayers = [wordLayer, sentenceLayer, morphemeLayer, alignmentLayer]
    .flatMap((tl) => tl?.spanLayers || [])
    .filter((sl) => !isSentenceLinkLayer(sl));
  const linkLayers = findSentenceLinkLayers(sentenceLayer);
  const spanLayers = allSpanLayers.map((sl) => ({
    id: sl.id,
    name: sl.name,
    scope: readScope(sl.config),
  }));
  // Which tagset governs each field. Carried on the field rather than on the
  // layer row because the importer builds fields from `schema.fields`, and a
  // tagset that arrives without its field is a list nothing enforces.
  const tagsetOf = new Map(
    allSpanLayers.map((sl) => [`${readScope(sl.config)}:${sl.name}`, readTagsetName(sl.config)]),
  );
  // The language a field records (config.igt.lang) travels with it: a FLEx or
  // ELAN import wrote it there, the FLEx and LIFT exports tag each field by
  // it, and an archive that dropped it brought a project back mislabelling
  // its glosses.
  const langOf = new Map(
    allSpanLayers.map((sl) => [`${readScope(sl.config)}:${sl.name}`, readFieldLang(sl.config)]),
  );
  // So does its Lexicon field, the entry field it pairs with: an import
  // never reads a field's name for it.
  const lexiconFieldOf = new Map(
    allSpanLayers.map((sl) => [`${readScope(sl.config)}:${sl.name}`, readLexiconField(sl.config)]),
  );
  // And a sentence field's role.
  const sentenceRoleOf = new Map(
    allSpanLayers.map((sl) => [`${readScope(sl.config)}:${sl.name}`, readSentenceRole(sl.config)]),
  );
  // And the language a person confirmed for a translation field, which a
  // model trainer outside the app translates into.
  const translationLanguageOf = new Map(
    allSpanLayers.map((sl) => [
      `${readScope(sl.config)}:${sl.name}`,
      readTranslationLanguage(sl.config),
    ]),
  );
  // And whether the document list shows its progress.
  const inListOf = new Map(
    allSpanLayers.map((sl) => [`${readScope(sl.config)}:${sl.name}`, readInList(sl.config)]),
  );
  // And whether a model trainer outside the app may train for the field, a
  // switch kept by layer id in project config and carried here by field.
  const switches = project?.config?.[IGT_NAMESPACE]?.[TRAINED_MODELS_KEY]?.fields;
  const trainedFields = new Set(
    allSpanLayers
      .filter((sl) => switches?.[sl.id] === true)
      .map((sl) => `${readScope(sl.config)}:${sl.name}`),
  );
  const fieldRow = (scope) => (name) => {
    const tagset = tagsetOf.get(`${scope}:${name}`);
    const lang = langOf.get(`${scope}:${name}`);
    const lexiconField = lexiconFieldOf.get(`${scope}:${name}`);
    const language = scope === 'Sentence' ? translationLanguageOf.get(`${scope}:${name}`) : null;
    return {
      name,
      ...(tagset ? { tagset } : {}),
      ...(lang ? { lang } : {}),
      // Always written, null for none: an import proposes one for a record
      // without the key (an archive older than the setting).
      lexiconField: lexiconField ?? null,
      // The same for a sentence field's role.
      ...(scope === 'Sentence'
        ? { sentenceRole: sentenceRoleOf.get(`${scope}:${name}`) ?? null }
        : {}),
      // Written only when one is confirmed: a record without it has none.
      ...(language ? { language } : {}),
      // Both written only when switched on.
      ...(inListOf.get(`${scope}:${name}`) ? { inList: true } : {}),
      ...(trainedFields.has(`${scope}:${name}`) ? { trainModel: true } : {}),
    };
  };
  // A maintainer's choice of the side of the trainer's split a document is
  // on, written on the document's manifest row, and only for a document in
  // the archive. The trainer's status and its models stay on the server.
  const sides = project?.config?.[IGT_NAMESPACE]?.[TRAINED_MODELS_SPLIT_KEY];
  const documentRow = (row) =>
    TRAINED_MODELS_SIDES.includes(sides?.[row.id])
      ? { ...row, trainModelSide: sides[row.id] }
      : row;
  // Project config this app owns, stored verbatim: defaults are the app's
  // business, not the archive's, so unset stays null.
  const igtConfig = (key) => project?.config?.[IGT_NAMESPACE]?.[key] ?? null;
  return {
    format: NATIVE_FORMAT_NAME,
    formatVersion: NATIVE_FORMAT_VERSION,
    exportedAt,
    asOf: asOf ?? null,
    // `igt`: whether this app set the project up, read as the import's end
    // reads it, so an import of a project only another app did makes no igt
    // setup of its own (Luke's ruling R37).
    project: {
      id: project?.id ?? null,
      name: project?.name ?? null,
      igt: readInitialized(project?.config),
    },
    schema: {
      orthographies: readOrthographies(wordLayer?.config) ?? [],
      fields: {
        sentence: fields.sentFields.map(fieldRow('Sentence')),
        word: fields.wordFields.map(fieldRow('Word')),
        morpheme: fields.morphFields.map(fieldRow('Morpheme')),
      },
      ignoredTokens: readIgnoredTokens(wordLayer?.config) ?? null,
      // Only when Baseline saves leave new text without words.
      ...(readTokenizeNewText(wordLayer?.config) ? {} : { tokenizeNewText: false }),
      // Only when the Analyze tab hides morphemes.
      ...(readShowMorphemes(morphemeLayer?.config) ? {} : { showMorphemes: false }),
      documentMetadata: readDocumentMetadata(project?.config) ?? [],
      autoAnalysis: igtConfig('autoAnalysis'),
      tagsets: igtConfig('tagsets'),
      languages: igtConfig('languages'),
      speakers: igtConfig('speakers'),
      serviceDefaults: igtConfig('serviceDefaults'),
      compose: igtConfig('compose'),
      exportPresets: igtConfig('export'),
      // Whether the trainer may train speech-to-text: a switch on the
      // time-alignment layer, which is no field, so it is carried here by
      // that role. Written only when switched on.
      ...(alignmentLayer && switches?.[alignmentLayer.id] === true
        ? { trainSpeechModel: true }
        : {}),
      // The labels links between sentences may take, null for a project
      // without the links layer.
      sentenceLinks: linkLayers.links ? { labels: linkLabelsOf(linkLayers.links) } : null,
    },
    layers: {
      baselineText: textLayer?.id ?? null,
      sentence: sentenceLayer?.id ?? null,
      word: wordLayer?.id ?? null,
      morpheme: morphemeLayer?.id ?? null,
      timeAlignment: alignmentLayer?.id ?? null,
      spanLayers,
      // What this app's layers are called. Setup names the layers it makes
      // itself, but a project another app set up first named them its own way.
      names: {
        baselineText: textLayer?.name ?? null,
        sentence: sentenceLayer?.name ?? null,
        word: wordLayer?.name ?? null,
        morpheme: morphemeLayer?.name ?? null,
        timeAlignment: alignmentLayer?.name ?? null,
      },
      // Every token layer on the baseline text, in the project's order: this
      // app's by role, another app's by its id in `otherLayers.tokenLayers`.
      tokenLayerOrder: tokenLayerOrder(textLayer),
    },
    // What other apps keep in the project, carried without being understood:
    // their project settings, and their layers with the settings on them. The
    // shared `plaid` settings go too, but for whose work is reviewed, which
    // names users and so goes with permissions, and the research opt-in, which
    // is the consent of the project that collects (UNCARRIED_PLAID_KEYS).
    otherConfig: configWithout(withoutPlaidKeys(project?.config, UNCARRIED_PLAID_KEYS.project), [
      IGT_NAMESPACE,
    ]),
    otherLayers: describeOtherLayers(textLayer),
    documents: documents?.map(documentRow),
    vocabularies,
    // What the project has decided, in its own words. Every other thing a
    // project says about itself is in `schema` above; this is the one that is
    // prose rather than configuration, so it stands beside the content.
    guidelines: (guidelines || []).map((g) => ({
      title: g.title ?? '',
      body: g.body ?? '',
      pinned: !!g.pinned,
    })),
    ...(files.length ? { files } : {}),
  };
}

function tokenLayerOrder(textLayer) {
  const tokenLayers = textLayer?.tokenLayers || [];
  const roleOf = new Map(ownTokenLayers(tokenLayers).map(([role, layer]) => [layer.id, role]));
  return tokenLayers.map((tl) => (roleOf.has(tl.id) ? { role: roleOf.get(tl.id) } : { id: tl.id }));
}

const relationLayerRows = (spanLayer) =>
  (spanLayer.relationLayers || []).map((rl) =>
    withConstraints({ id: rl.id, name: rl.name ?? null, config: rl.config || {} }, rl),
  );

/**
 * Everything on the baseline text layer that another app put there, as layer
 * descriptions an importer can make again (see domain/otherLayers.js).
 *
 * - `config`: what this app's own text and token layers hold under namespaces
 *   other than `igt`, by role, `plaid` without the role (setup writes `igt`
 *   and the role itself).
 * - `constraints`: the layer rules this app's own token layers hold under
 *   namespaces other than `igt`, by role, when any does. Every other layer
 *   described here carries its own rules the same way, all namespaces, under
 *   `constraints` (absent when it holds none).
 * - `spanLayers`: span layers on this app's token layers that it has no field
 *   for, plus any field that other apps hang relation layers or settings on.
 *   The spans on them are in each document already (a field's in the tree, the
 *   rest in `extraSpans`), so only the layer, its settings and its relation
 *   layers are described here.
 * - `tokenLayers`: every other token layer, parents before the layers nested
 *   in them, with its span and relation layers. The parent is named by role
 *   when it is one of this app's layers, and by id when it is another of
 *   these, since only this app's layers are known to the importer by role.
 *
 * A token layer's overlap mode and parent are not in a project read, so the
 * caller supplies them on the layer (`overlapMode`, `parentTokenLayer`).
 */
function describeOtherLayers(textLayer) {
  const tokenLayers = textLayer?.tokenLayers || [];
  const own = ownTokenLayers(tokenLayers);
  const roleOf = new Map(own.map(([role, layer]) => [layer.id, role]));

  const config = {};
  for (const [role, layer] of [[ROLES.BASELINE, textLayer], ...own]) {
    const rest = configWithout(withoutPlaidKeys(layer?.config, UNCARRIED_PLAID_KEYS.layer), [
      IGT_NAMESPACE,
    ]);
    if (nonEmpty(rest)) config[role] = rest;
  }
  const constraints = {};
  for (const [role, layer] of own) {
    const rules = constraintsWithout(layer, [IGT_NAMESPACE]);
    if (rules) constraints[role] = rules;
  }

  const spanLayers = [];
  for (const [role, layer] of own) {
    for (const sl of layer.spanLayers || []) {
      // This app's own, carried in IGT terms (`sentenceLinks`).
      if (isSentenceLinkLayer(sl)) continue;
      const scope = readScope(sl.config);
      const rest = configWithout(sl.config, [IGT_NAMESPACE]);
      const relationLayers = relationLayerRows(sl);
      const rules = constraintsWithout(sl, [IGT_NAMESPACE]);
      if (scope && !nonEmpty(rest) && !relationLayers.length && !rules) continue;
      spanLayers.push({
        id: sl.id,
        tokenLayer: role,
        scope,
        name: sl.name ?? null,
        config: rest,
        ...(rules ? { constraints: rules } : {}),
        relationLayers,
      });
    }
  }

  const parentRef = (id) => {
    if (id == null) return null;
    return roleOf.has(id) ? { role: roleOf.get(id) } : { id };
  };
  const others = parentsFirst(otherTokenLayers(tokenLayers), (tl) => tl.parentTokenLayer);
  return {
    config,
    ...(nonEmpty(constraints) ? { constraints } : {}),
    spanLayers,
    tokenLayers: others.map((tl) =>
      withConstraints(
        {
          id: tl.id,
          name: tl.name ?? null,
          overlapMode: tl.overlapMode ?? null,
          parent: parentRef(tl.parentTokenLayer),
          config: tl.config || {},
          spanLayers: (tl.spanLayers || []).map((sl) =>
            withConstraints(
              {
                id: sl.id,
                name: sl.name ?? null,
                config: sl.config || {},
                relationLayers: relationLayerRows(sl),
              },
              sl,
            ),
          ),
        },
        tl,
      ),
    ),
  };
}

// ---- vocabularies/*.json ----------------------------------------------------

/**
 * One vocabulary. Items keep the order the server returned them in, which IS
 * creation order, and a re-importer recreates them in array order to preserve
 * it (entries spelled alike are numbered by creation order).
 *
 * Do NOT re-sort by id. UUIDv7 ids only order across MILLISECONDS, and a bulk
 * import writes thousands of items inside one millisecond, where the rest of
 * the id is random. Sorting by id therefore shuffles every batch: it was
 * measured scrambling a 4,591-item lexicon down to 9 items still in place, so
 * each export/import cycle permuted the whole vocabulary.
 */
export function serializeVocabularyNative(vocab, { comments = [], onWarning = null } = {}) {
  // The field list as the vocabulary stores it, in its order, `null` when it
  // lists none: the built-in fields the editor shows whether listed or not
  // are not added, so an import writes back what was there. A field's
  // `tagset` names one of the vocabulary's own tagsets (below) and `lang` is a
  // FLEx custom field's writing system. `type`, `many` and `scope` say a field
  // is an Entry field or a headword-only one. Each is written only when
  // stored, so a plain field stays `{name, inline}`. `role` is always written,
  // null for none: an import gives a field whose record lacks the key (an
  // archive older than roles) the role its name proposes.
  const stored = readVocabFields(vocab?.config);
  const fields =
    stored && typeof stored === 'object'
      ? Object.entries(stored).map(([name, cfg]) => {
          const f = cfg && typeof cfg === 'object' ? cfg : {};
          return {
            name,
            inline: !!f.inline,
            ...(f.tagset != null ? { tagset: f.tagset } : {}),
            ...(f.lang != null ? { lang: f.lang } : {}),
            ...(f.type != null ? { type: f.type } : {}),
            ...(f.many != null ? { many: f.many } : {}),
            ...(f.scope != null ? { scope: f.scope } : {}),
            role: f.role ?? null,
          };
        })
      : null;
  // `nativeImportId` is bookkeeping this app stamps on an entry it created from
  // an archive, pointing back at the source. It is not the project's data, and
  // carrying it out again made the archive non-idempotent, since importing and
  // re-exporting added a key to all 598 entries that had not been there the
  // first time. The importer stamps a fresh one on whatever it creates.
  const items = (vocab?.items || []).map((it) =>
    withMetadata({ id: it.id, form: it.form }, withoutImportKeys(it.metadata)),
  );
  // The vocabulary's tagsets, verbatim like the project's: null when unset.
  const tagsets = vocab?.config?.[IGT_NAMESPACE]?.tagsets ?? null;
  // What other apps keep on the vocabulary, verbatim: plaid-dict's
  // publication record lives under `config.dict`, and a dictionary that lost
  // it on the way through an archive would come back as no dictionary at all.
  const config = Object.fromEntries(
    Object.entries(vocab?.config || {}).filter(([ns]) => ns !== IGT_NAMESPACE),
  );
  // Comments on the vocabulary's entries. An entry is the only thing in a
  // vocabulary a comment can be about, so a comment whose entry is not in
  // `items` is one whose entry has been deleted.
  const itemIds = new Set(items.map((it) => it.id));
  const nodes = commentNodes(comments, (type, id) => type === 'vocab-item' && itemIds.has(id));
  const dropped = (comments || []).length - nodes.length;
  if (dropped > 0) {
    onWarning?.(
      message(
        '{n, plural, one {# comment on deleted entries not exported} other {# comments on deleted entries not exported}}',
        { n: dropped },
      ),
    );
  }
  return {
    id: vocab?.id ?? null,
    name: vocab?.name ?? null,
    fields,
    tagsets,
    ...(Object.keys(config).length ? { config } : {}),
    items,
    ...(nodes.length ? { comments: nodes } : {}),
  };
}

// ---- documents/*.json -------------------------------------------------------

// {id, value, metadata?} — the span id makes provenance round-trippable and
// lets entries sharing an id across tokens be recognized as one span.
// Where each annotation and vocab link sits in the order the project holds
// them. Which of two on one token the editor shows is decided by that order,
// so it is data: an archive that did not record it brought a project back
// showing the other one, since the tree's annotations were created before the
// extras whatever their order had been.
//
// Ranked by id, which core mints in order (plaid.sql.common/new-uuid), rather
// than by the order this walk meets them: the walk goes layer by layer, so its
// numbering would differ between a project and its re-import even when both
// hold the same order.
function serverOrder(raw) {
  const ids = [];
  for (const tl of raw?.textLayers || []) {
    for (const tkl of tl.tokenLayers || []) {
      for (const sl of tkl.spanLayers || []) for (const s of sl.spans || []) ids.push(s.id);
      for (const v of tkl.vocabs || []) for (const l of v.vocabLinks || []) ids.push(l.id);
    }
  }
  ids.sort();
  return new Map(ids.map((id, i) => [id, i]));
}

const fieldEntry = (span, order) =>
  withMetadata(
    { id: span.id, value: span.value ?? null, ...orderOf(order, span.id) },
    span.metadata,
  );

const orderOf = (order, id) => {
  const at = order?.get(id);
  return at == null ? {} : { order: at };
};

// The entries shown on one token. Each span is recorded with the token it was
// written under, since the tree holds a span only where it is the annotation
// the editor shows: a span over two words that loses that place on one of them
// is in the tree under the other alone, and the sweep below has to know.
const fieldEntries = (annotations, tokenId, ctx) => {
  const out = {};
  for (const [name, span] of Object.entries(annotations || {})) {
    if (!span) continue;
    out[name] = fieldEntry(span, ctx.order);
    if (span.id == null) continue;
    let under = ctx.emittedSpans.get(span.id);
    if (!under) ctx.emittedSpans.set(span.id, (under = new Set()));
    under.add(tokenId);
  }
  return out;
};

// A token's own precedence, as stored. The derived view reads an unset one as
// 1, which the archive must not: it records what the project holds.
const withPrecedence = (node, precedence) => (precedence == null ? node : { ...node, precedence });

// Walk the raw embedded vocab links once. A link is a candidate for inlining
// on its word/morpheme node when it targets exactly one token and carries an
// item; among several such links on one token, the LAST wins — matching what
// the editor displays (derive.js collectSingleTokenVocabLinks overwrites).
// Everything else — multi-token links, item-less links, displaced earlier
// links — goes to extraVocabLinks verbatim. Candidates whose token never
// appears in the sentence tree are flushed to extras at the end
// (consumeRemaining), so links on orphan/sentence/alignment tokens are never
// silently dropped.
const extraLinkOf = (entry) =>
  withMetadata(
    {
      id: entry.id,
      vocabId: entry.vocabId,
      itemId: entry.itemId,
      tokens: entry.tokens,
      order: entry.order,
    },
    entry.metadata,
  );

const linkIndexFromRaw = (raw, order) => {
  const byToken = new Map();
  const extras = [];
  (raw?.textLayers || []).forEach((tl) => {
    (tl.tokenLayers || []).forEach((tkl) => {
      (tkl.vocabs || []).forEach((vocab) => {
        (vocab.vocabLinks || []).forEach((link) => {
          const itemId = link?.vocabItem?.id ?? link?.vocabItem ?? null;
          const entry = {
            id: link.id,
            vocabId: vocab.id,
            itemId,
            tokens: link.tokens || [],
            metadata: link.metadata,
            // The same rank a span carries, and for the same reason: among two
            // links on one token the editor shows the last.
            order: order?.get(link.id),
          };
          if (entry.tokens.length === 1 && itemId != null) {
            const displaced = byToken.get(entry.tokens[0]);
            if (displaced) extras.push(extraLinkOf(displaced));
            byToken.set(entry.tokens[0], entry);
          } else {
            extras.push(extraLinkOf(entry));
          }
        });
      });
    });
  });
  return {
    extras,
    consume(tokenId) {
      const link = byToken.get(tokenId);
      if (!link) return null;
      byToken.delete(tokenId);
      return withMetadata(
        { linkId: link.id, vocabId: link.vocabId, itemId: link.itemId, order: link.order },
        link.metadata,
      );
    },
    consumeRemaining() {
      for (const entry of byToken.values()) extras.push(extraLinkOf(entry));
      byToken.clear();
    },
  };
};

// Split a raw token-metadata map: configured orthography keys are lifted
// into `orthographies` (preserving the unset-vs-'' distinction); everything
// else — including the keys of UNconfigured orthographies — stays in `metadata`.
const splitOrthographies = (metadata, orthographyNames) => {
  const orthographies = {};
  const rest = { ...(metadata || {}) };
  for (const name of orthographyNames) {
    const key = orthographyKey(name);
    if (Object.prototype.hasOwnProperty.call(rest, key)) {
      orthographies[name] = rest[key];
      delete rest[key];
    }
  }
  return { orthographies, rest };
};

function morphemeNode(m, linkIndex, ctx) {
  ctx.emittedTokenIds.add(m.id);
  const metadata = { ...(m.metadata || {}) };
  const node = {
    ...withPrecedence({ id: m.id, begin: m.begin, end: m.end }, ctx.precedenceOf.get(m.id)),
    text: m.content ?? '',
  };
  // form '' is meaningful (present-but-empty) — lift only when the key exists,
  // mirroring morphFormOf's present-vs-absent distinction.
  if (Object.prototype.hasOwnProperty.call(metadata, 'form')) {
    node.form = metadata.form ?? '';
    delete metadata.form;
  }
  if (Object.prototype.hasOwnProperty.call(metadata, 'morphType')) {
    node.morphType = metadata.morphType;
    delete metadata.morphType;
  }
  const out = withMetadata(node, metadata);
  out.fields = fieldEntries(m.annotations, m.id, ctx);
  const vocab = linkIndex.consume(m.id);
  if (vocab) out.vocab = vocab;
  return out;
}

function wordNode(token, orthographyNames, linkIndex, ctx) {
  ctx.emittedTokenIds.add(token.id);
  const { orthographies, rest } = splitOrthographies(token.metadata, orthographyNames);
  const node = withMetadata(
    {
      ...withPrecedence(
        { id: token.id, begin: token.begin, end: token.end },
        ctx.precedenceOf.get(token.id),
      ),
      text: token.content ?? '',
      orthographies,
    },
    rest,
  );
  node.fields = fieldEntries(token.annotations, token.id, ctx);
  const vocab = linkIndex.consume(token.id);
  if (vocab) node.vocab = vocab;
  // The archive records what is STORED. A word nobody has segmented shows a
  // morpheme that is not stored anywhere (derive synthesizes it, see
  // domain/virtualMorpheme.js) and holds nothing beyond the word: writing it
  // would put a synthetic id into a format whose ids are correlation keys, and
  // a round-trip would turn it into a real row that the source never had.
  // Importing the archive derives it again.
  node.morphemes = (token.morphemes || [])
    .filter((m) => !m.virtual)
    .map((m) => morphemeNode(m, linkIndex, ctx));
  return node;
}

// Everything in the raw substrate that the sentence tree missed: tokens
// outside every sentence extent (or morphemes matching no word), spans beyond
// the first per layer+token, AND spans the tree did emit under fewer tokens
// than they cover — field entries carry no token list, so a span over [tree
// token, orphan token], or over two words one of which shows another
// annotation, needs its full record here for the membership to survive (the
// spec makes the extraSpans record authoritative when its id also appears as
// a field entry). Sweeps ALL span layers on all
// four token layers — including unscoped layers and the alignment layer's,
// which the derived view ignores entirely. layerInfo references the same
// live raw objects.
function completenessSweep(layerInfo, ctx) {
  const wordLayer = layerInfo.primaryTokenLayer;
  const sentenceLayer = layerInfo.sentenceTokenLayer;
  const morphemeLayer = layerInfo.morphemeTokenLayer;
  const alignmentLayer = layerInfo.alignmentTokenLayer;
  const orphanTokens = [];
  const sweepTokens = (layer, label) => {
    for (const t of layer?.tokens || []) {
      if (ctx.emittedTokenIds.has(t.id)) continue;
      const node = { layer: label, id: t.id, begin: t.begin, end: t.end };
      if (t.precedence != null) node.precedence = t.precedence;
      orphanTokens.push(withMetadata(node, t.metadata));
    }
  };
  sweepTokens(sentenceLayer, 'sentence');
  sweepTokens(wordLayer, 'word');
  sweepTokens(morphemeLayer, 'morpheme');

  const extraSpans = [];
  for (const tl of [wordLayer, sentenceLayer, morphemeLayer, alignmentLayer]) {
    for (const sl of tl?.spanLayers || []) {
      // A link's ends are carried as the link's sentences (`sentenceLinks`).
      if (isSentenceLinkLayer(sl)) continue;
      const scope = readScope(sl.config);
      for (const s of sl.spans || []) {
        const tokens = s.tokens || [];
        const under = ctx.emittedSpans.get(s.id);
        if (under && tokens.every((t) => under.has(t))) continue;
        extraSpans.push(
          withMetadata(
            {
              ...orderOf(ctx.order, s.id),
              id: s.id,
              layer: { id: sl.id, name: sl.name, scope },
              tokens,
              value: s.value ?? null,
            },
            s.metadata,
          ),
        );
      }
    }
  }
  return { orphanTokens, extraSpans };
}

/**
 * The document's share of `otherLayers` in project.json: the tokens and spans
 * on the token layers this app does not own, and the relations on every
 * relation layer, whichever span layer it hangs on. Each list names its layer
 * by id, which the manifest describes, and holds what the server holds (a
 * zero-width token stays one). Token layers come parents first, the order
 * their tokens can be made in. `ids` are what a comment can be anchored to.
 * `data` is null when the document holds none of it.
 */
function otherLayerData(layerInfo) {
  const tokenLayers = layerInfo.primaryTextLayer?.tokenLayers || [];
  const others = parentsFirst(otherTokenLayers(tokenLayers), (tl) => tl.parentTokenLayer);
  const tokens = [];
  const spans = [];
  const relations = [];
  const ids = { token: new Set(), span: new Set(), relation: new Set() };
  for (const tl of others) {
    if (!tl.tokens?.length) continue;
    tokens.push({
      layer: tl.id,
      tokens: tl.tokens.map((t) => {
        ids.token.add(t.id);
        const node = { id: t.id, begin: t.begin, end: t.end };
        if (t.precedence != null) node.precedence = t.precedence;
        return withMetadata(node, t.metadata);
      }),
    });
  }
  for (const sl of others.flatMap((tl) => tl.spanLayers || [])) {
    if (!sl.spans?.length) continue;
    spans.push({
      layer: sl.id,
      spans: sl.spans.map((s) => {
        ids.span.add(s.id);
        return withMetadata(
          { id: s.id, tokens: s.tokens || [], value: s.value ?? null },
          s.metadata,
        );
      }),
    });
  }
  for (const rl of tokenLayers.flatMap((tl) =>
    (tl.spanLayers || []).flatMap((sl) => sl.relationLayers || []),
  )) {
    if (!rl.relations?.length || isSentenceLinkLayer(rl)) continue;
    relations.push({
      layer: rl.id,
      relations: rl.relations.map((r) => {
        ids.relation.add(r.id);
        return withMetadata(
          { id: r.id, source: r.source, target: r.target, value: r.value ?? null },
          r.metadata,
        );
      }),
    });
  }
  const empty = !tokens.length && !spans.length && !relations.length;
  return { data: empty ? null : { tokens, spans, relations }, ids };
}

// A time the segment does not hold is left out rather than written as null,
// so a segment nobody has timed yet comes back without the keys.
const has = (obj, key) => obj != null && Object.prototype.hasOwnProperty.call(obj, key);
const alignmentNodes = (alignmentTokens) =>
  (alignmentTokens || []).map((t) => {
    const metadata = { ...(t.metadata || {}) };
    delete metadata.timeBegin;
    delete metadata.timeEnd;
    return withMetadata(
      {
        ...withPrecedence({ id: t.id, begin: t.begin, end: t.end }, t.precedence),
        ...(has(t.metadata, 'timeBegin') ? { timeBegin: t.metadata.timeBegin } : {}),
        ...(has(t.metadata, 'timeEnd') ? { timeEnd: t.metadata.timeEnd } : {}),
      },
      metadata,
    );
  });

/**
 * Comment nodes for an archive file. Comments are SOCIAL data and behave
 * unlike everything else archived here: they carry an identity (the author id
 * IS an email) and wall-clock times that are not the export's own, and they
 * are not versioned, so `asOf` exports omit them entirely (see runExport).
 *
 * `archived(type, id)` says whether the anchor is in the file being written.
 * A comment outlives its anchor on the server, and a project can hold entities
 * this archive does not carry (whatever is on a text layer other than the
 * baseline), so a comment can be about something the file has no node for.
 * Such a comment is dropped here: a re-importer would have
 * nothing to hang it on, and the server refuses a comment on a missing anchor.
 * The caller counts what was dropped and warns once per file.
 *
 * `anchor.id` and `id` are correlation keys like every other id in the
 * archive. `author.name` is the display name AT EXPORT TIME — a label, since
 * display names change and the id is the identity. `anchorLabel` is the
 * caption the comment was posted with (what it is about, in words); it is
 * what a comment shows once its anchor is gone.
 */
function commentNodes(comments, archived = () => true) {
  return (comments || [])
    .filter((c) => c && archived(c.entityType, c.entityId))
    .map((c) => ({
      id: c.id,
      anchor: { type: c.entityType, id: c.entityId },
      anchorLabel: c.anchorLabel ?? null,
      author: { id: c.author?.id ?? null, name: c.author?.name ?? null },
      body: c.body ?? '',
      createdAt: c.createdAt ?? null,
      updatedAt: c.updatedAt ?? null,
    }));
}

/**
 * One document. `mediaFile` is the archive path of the embedded media (or
 * null). Offsets are code points into baseline.body; times are seconds.
 * `comments` are the document's, shaped by runExport's loader; `onWarning`
 * hears how many of them the file could not carry.
 */
export function serializeDocumentNative(
  igtDoc,
  { mediaFile = null, comments = [], onWarning = null } = {},
) {
  const raw = igtDoc.raw || {};
  const layerInfo = igtDoc.layerInfo || {};
  const orthographyNames = (readOrthographies(layerInfo.primaryTokenLayer?.config) || [])
    .map((o) => o?.name)
    .filter((n) => typeof n === 'string' && n !== '');
  const order = serverOrder(raw);
  const linkIndex = linkIndexFromRaw(raw, order);
  const precedenceOf = new Map();
  for (const tl of [layerInfo.primaryTokenLayer, layerInfo.morphemeTokenLayer]) {
    for (const t of tl?.tokens || []) precedenceOf.set(t.id, t.precedence);
  }
  const ctx = { emittedTokenIds: new Set(), emittedSpans: new Map(), order, precedenceOf };

  const sentences = (igtDoc.sortedSentences || []).map((s) => {
    ctx.emittedTokenIds.add(s.id);
    const node = withMetadata(
      withPrecedence({ id: s.id, begin: s.begin, end: s.end }, s.sentenceToken?.precedence),
      s.sentenceToken?.metadata,
    );
    node.fields = fieldEntries(s.annotations, s.id, ctx);
    node.words = (s.tokens || []).map((t) => wordNode(t, orthographyNames, linkIndex, ctx));
    return node;
  });

  // Every alignment token is exported (the `alignment` array), so they count
  // as reachable for the span sweep's membership check.
  for (const t of igtDoc.alignmentTokens || []) ctx.emittedTokenIds.add(t.id);
  // Inline-candidate links whose token never appeared in the tree (links on
  // orphan/sentence/alignment tokens) must still be archived.
  linkIndex.consumeRemaining();

  const { orphanTokens, extraSpans } = completenessSweep(layerInfo, ctx);
  // The extras in the order the project holds them, so the file says the same
  // thing whichever way they were met, and an import that recreates them in
  // this order gives back the project it came from. Annotations go by layer
  // first: an import creates them a layer at a time (the bulk endpoint takes
  // one layer per call), so only the order WITHIN a layer survives, which is
  // also the only order that decides anything on screen.
  const byOrder = (a, b) => (a.order ?? Infinity) - (b.order ?? Infinity);
  const layerKey = (sp) => `${sp.layer?.scope}:${sp.layer?.name}`;
  extraSpans.sort((a, b) => byCodePoint(layerKey(a), layerKey(b)) || byOrder(a, b));
  linkIndex.extras.sort(byOrder);
  const text = layerInfo.primaryTextLayer?.text;
  const other = otherLayerData(layerInfo);
  // Links between two of the document's sentences, by sentence id.
  const sentenceLinks = (igtDoc.sentenceLinks || []).map((l) =>
    withMetadata({ id: l.id, source: l.source, target: l.target, label: l.label }, l.metadata),
  );
  const linkIds = new Set(sentenceLinks.map((l) => l.id));

  // What this file has a node for: the tree, the alignment, the sweep's
  // leftovers, and other apps' layers. A comment anchored anywhere else is
  // dropped (see commentNodes).
  const tokenIds = new Set([...ctx.emittedTokenIds, ...other.ids.token]);
  for (const t of orphanTokens) tokenIds.add(t.id);
  const spanIds = new Set([...ctx.emittedSpans.keys(), ...other.ids.span]);
  for (const sp of extraSpans) spanIds.add(sp.id);
  const archived = (type, id) => {
    switch (type) {
      case 'document':
        return id != null && id === raw.id;
      case 'text':
        return id != null && id === text?.id;
      case 'token':
        return tokenIds.has(id);
      case 'span':
        return spanIds.has(id);
      case 'relation':
        return other.ids.relation.has(id) || linkIds.has(id);
      default:
        return false;
    }
  };
  const nodes = commentNodes(comments, archived);
  const dropped = (comments || []).length - nodes.length;
  if (dropped > 0) {
    onWarning?.(
      message(
        '{n, plural, one {# comment not exported (their subject is deleted, or belongs to another app)} other {# comments not exported (their subject is deleted, or belongs to another app)}}',
        { n: dropped },
      ),
    );
  }

  return {
    id: raw.id ?? null,
    name: raw.name ?? null,
    version: raw.version ?? null,
    mediaFile,
    // Wholesale, since the derived view filters this, except for the marks
    // an import leaves (stamps.js), which are its bookkeeping, not data.
    metadata: withoutStampKeys(raw.metadata),
    baseline: withMetadata({ textId: text?.id ?? null, body: text?.body ?? '' }, text?.metadata),
    sentences,
    alignment: alignmentNodes(igtDoc.alignmentTokens),
    extraVocabLinks: linkIndex.extras,
    extraSpans,
    orphanTokens,
    ...(sentenceLinks.length ? { sentenceLinks } : {}),
    ...(other.data ? { otherLayers: other.data } : {}),
    ...(nodes.length ? { comments: nodes } : {}),
  };
}
