// The CLDF import as a function: what a build (buildCldfDocuments) makes in a
// new project, as an import structure (projectPlan.js says the shape), with
// nothing written and nothing read from a server.
//
//   planCldfProject(build, projectName, {mint})   a new project from a dataset
//   planLexiconItems(entries, {mint})             one vocabulary's entries
//
// What the engine (importEngine.js) decided from what the server answered is
// decided here from the plan itself: which vocabulary each entry goes into
// (the project's vocabularies are the ones planned), which items exist and
// which senses are already placed (none, in a vocabulary made by this
// import), whether the field list differs from what setup seeded, and
// whether the project already names its languages (it does not, being new).
//
// The dataset's lexicon is planned as the vocabularies of the project part,
// shaped as core reads one (`vocabLayers.get(id, true)`): `{id, name, config,
// items: [{id, form, metadata}]}`. A sense's place (`parent`, `senseOrder`)
// is in its metadata from the start, where the engine set it once every item
// had an id.

import { uuidv7 } from '@larc-iu/plaid-client';
import { sameName } from '@ui/lib/nameKey.js';
import { t } from '@ui/lib/i18n.js';
import { IGT_NAMESPACE } from '../../domain/igtConfig.js';
import { ENTRY_ROLES, isReservedFieldName, seedDefaultFields } from '../../domain/vocabFields.js';
import { statusFieldSeed } from '../../domain/vocabDictionary.js';
import { languagesToRecord } from '../projectLanguages.js';
import { resolveIgtTargets, setupDataFor } from '../project.js';
import { planBuiltDocument, planNewProject } from '../projectPlan.js';

/** The import record's kind for a CLDF dataset. Stored, not shown. */
export const CLDF_IMPORT_KIND = 'CLDF'; // i18n-ignore: stored

/** The audit label and reference a CLDF import is filed under. */
// i18n-ignore: an audit label, stored on the server
export const CLDF_OPERATION = { label: 'Import CLDF dataset', kind: 'import', ref: 'format:cldf' };

/** A new project's name: the dataset's title, else the file's name. */
export const cldfProjectName = (dataset, fileName) =>
  dataset.title || fileName.replace(/\.zip$/i, '');

/** What the import record names as its source. */
export const cldfSource = (dataset) => dataset?.title ?? null;

/** The key a lexicon item carries its CLDF entry id under, as provenance. */
const ITEM_SOURCE_KEY = 'cldfEntry';

// The entry keys the importer itself fills from CLDF's own columns, and the
// role each holds. Any other column becomes a field without one.
const COLUMN_ROLES = {
  gloss: ENTRY_ROLES.GLOSS,
  definition: ENTRY_ROLES.DEFINITION,
  pos: ENTRY_ROLES.POS,
};

/** The name an entry that names no vocabulary goes under. */
const DEFAULT_LEXICON = 'Lexicon'; // i18n-ignore: a vocabulary name, stored

/**
 * The vocabularies a lexicon names, in first-seen order. An entry that names
 * none goes under `fallback`. Empty when there is no lexicon at all.
 */
export const lexiconNames = (lexicon, fallback = DEFAULT_LEXICON) => {
  if (!lexicon?.length) return [];
  const names = [];
  for (const e of lexicon) {
    const name = e.vocabulary || fallback;
    if (!names.includes(name)) names.push(name);
  }
  return names;
};

/** The setup-wizard input derived from a build. */
export function deriveSetupData(build, projectName, { vocabularyName = DEFAULT_LEXICON } = {}) {
  return setupDataFor({
    projectName,
    orthographies: build.schema.orthographies,
    // The gloss, translation and comment fields are in the dataset's meta
    // language by the format's own definition. A dataset translated into
    // several has each translation named after its language, and the build
    // says which. Recorded, so the FLEx export tags them without anyone
    // typing the code. A custom column's language is not known.
    // A field bound to Translated_Text or Comment says what it holds.
    fields: build.schema.fields.map((f) => ({
      name: f.name,
      scope: f.scope,
      lang:
        f.lang ??
        // A field CLDF's Gloss, Translated_Text or Comment filled is in the
        // meta language, whatever it is called.
        (f.bound ? build.languages?.meta?.iso639P3 || null : null),
      ...(f.sentenceRole ? { sentenceRole: f.sentenceRole } : {}),
    })),
    // A dataset says nothing about which words to skip, so the project gets
    // the rule every new project starts with, the one the build assumed.
    // One vocabulary per name the dataset gives its entries (our own export
    // writes a Vocabulary column), else one under the default name.
    vocabularies: lexiconNames(build.lexicon, vocabularyName).map((name, i) => ({
      id: i === 0 ? 'new-cldf-lexicon' : `new-cldf-lexicon-${i + 1}`,
      name,
    })),
    documentMetadata: build.schema.documentMetadata.map((m) => m.name),
  });
}

/** Resolve engine write targets. Throws when setup did not produce them. */
export function resolveTargets(project, build) {
  return resolveIgtTargets(project, build.schema.fields);
}

/**
 * One vocabulary's entries from the build's lexicon, as items to make:
 * `{items, fieldKeys}`, `items` being `[{id, key, form, metadata}]` in the
 * order the engine made them (each headword, then its senses), every one
 * stamped with its CLDF entry id (`ITEM_SOURCE_KEY`), and each sense placed
 * under its headword (`parent`, `senseOrder` from 1). `fieldKeys` are the
 * keys the items carry that the vocabulary's field list must declare.
 *
 * A CLDF entry with more than one sense becomes a headword with its senses
 * under it, as the FLEx import does. With one sense, the sense IS the entry.
 * An entry of our own export (`ownSenses`) keeps its own values, and each of
 * its sense rows is a sense under it, however few. Two entries of one id are
 * both made, and the senses go under the later one, as they did.
 */
export function planLexiconItems(lexicon, { mint = uuidv7 } = {}) {
  const pending = [];
  const places = [];
  const senseKey = (entry, sense) => `${entry.id}/${sense.id}`;
  for (const entry of lexicon) {
    const split = (entry.senses?.length ?? 0) > (entry.ownSenses ? 0 : 1);
    if (split) {
      for (const [i, sense] of entry.senses.entries()) {
        places.push({ key: senseKey(entry, sense), parentKey: entry.id, senseOrder: i + 1 });
      }
    }
    const metadata = { ...entry.metadata };
    if (entry.ownSenses) {
      // Its own values are its own: the entry row holds every one of them.
    } else if (split) {
      // The senses hold these now, one meaning each.
      delete metadata.gloss;
      delete metadata.definition;
    } else {
      // One sense is the entry's own meaning, so what its row carried (its
      // part of speech, its definition, its own fields) belongs on the entry
      // rather than being dropped with the row. The entry's own values win.
      const only = entry.senses?.[0];
      if (only) Object.assign(metadata, { ...(only.metadata || {}), ...metadata });
    }
    pending.push({ key: entry.id, form: entry.form, metadata });
    if (!split) continue;
    for (const sense of entry.senses) {
      pending.push({
        key: senseKey(entry, sense),
        form: entry.form,
        metadata: {
          ...(sense.metadata || {}),
          // A sense row with a definition and no gloss carries the definition
          // as its description (the column is required); it is a definition
          // still, not a gloss.
          ...(sense.description ? { gloss: sense.description } : {}),
        },
      });
    }
  }
  // The field list is the union of what the items actually carry, with the
  // settled core fields always present. A reserved key is structure, never a
  // field: `homograph` rides in on an entry's metadata and would otherwise be
  // declared as one, which the UI forbids creating by hand and the exporter
  // would write out a second time as its own column.
  const fieldKeys = new Set(['gloss', 'pos', 'definition', 'morphType']);
  const addKey = (k) => {
    if (!isReservedFieldName(k)) fieldKeys.add(k);
  };
  for (const entry of lexicon) {
    for (const k of Object.keys(entry.metadata)) addKey(k);
    // A sense carries fields of its own, which the schema has to declare too.
    for (const sense of entry.senses || []) {
      for (const k of Object.keys(sense.metadata || {})) addKey(k);
    }
  }

  const items = pending.map((p) => ({
    id: mint(),
    key: p.key,
    form: p.form,
    metadata: { ...p.metadata, [ITEM_SOURCE_KEY]: p.key },
  }));
  // The id each key was made under, the later one for a key made twice.
  const idOf = new Map(items.map((it) => [it.key, it.id]));
  const placeOf = new Map(
    places.map((p) => [p.key, { parent: idOf.get(p.parentKey), senseOrder: p.senseOrder }]),
  );
  for (const it of items) {
    const place = placeOf.get(it.key);
    if (place && idOf.get(it.key) === it.id) {
      it.metadata.parent = place.parent;
      it.metadata.senseOrder = place.senseOrder;
    }
  }
  return { items, fieldKeys };
}

/** How a field a CLDF lexicon brings is declared on a vocabulary that lacks it. */
export const declareLexiconField = (name) => ({
  // name-ok: proposal at creation, a new field only
  inline: name === 'gloss' || name === 'pos',
  // The keys the dataset's own columns fill (a sense's Description, its
  // Definition, a Part of Speech) say what they hold.
  ...(COLUMN_ROLES[name] ? { role: COLUMN_ROLES[name] } : {}),
});

/**
 * `fields` (a vocabulary's field list) with `keys` it lacks appended, as
 * declareField makes them: merged into what the vocabulary declares, never
 * written over it, as the engine's mergeFieldSchema merges them.
 */
const mergeFields = (fields, keys) => {
  const out = { ...fields };
  for (const name of keys) if (!(name in out)) out[name] = declareLexiconField(name);
  return out;
};

/**
 * A new vocabulary as project setup makes one, with its config (the core
 * fields plus Status and its list, statusFieldSeed) and no items yet.
 */
const newVocabulary = (name, mint) => {
  const seed = statusFieldSeed({ fieldsConfig: seedDefaultFields(), tagsets: {} });
  return {
    id: mint(),
    name,
    config: { [IGT_NAMESPACE]: { tagsets: seed.tagsets, fields: seed.fieldsConfig } },
    items: [],
  };
};

/**
 * A new project from a CLDF build: the project setup would make for it,
 * named `projectName`, a vocabulary per lexicon name holding its entries,
 * the languages the dataset's LanguageTable names, and every document.
 *
 * Answers an import structure with `media` (each document's recording, to be
 * made playable before it goes up: `prepare`), `warnings` (`{text,
 * document}`, the build's then each document's) and `results`
 * (`{imported}`). `mint` makes each id.
 */
export function planCldfProject(build, projectName, { mint = uuidv7 } = {}) {
  const setupData = deriveSetupData(build, projectName);
  // The vocabularies are planned below, where the engine's choices are.
  const project = planNewProject({ ...setupData, vocabulary: { vocabularies: [] } }, { mint });
  const vocabs = setupData.vocabulary.vocabularies.map((v) => newVocabulary(v.name, mint));
  if (vocabs.length) project.vocabs = vocabs;

  // The dataset's LanguageTable is where the project's language identity
  // comes from, and it knows more than a tag: a name, a Glottocode and
  // coordinates.
  const languages = languagesToRecord(project.config, build.languages);
  if (languages) project.config[IGT_NAMESPACE].languages = languages;

  const warnings = [];
  const warn = (text, document = null) => warnings.push({ text, document });
  for (const w of build.warnings) warn(w);

  // Each vocabulary the dataset names, into the project vocabulary of that
  // name, and with one lexicon and one vocabulary, whatever it is called.
  const names = lexiconNames(build.lexicon);
  for (const name of names) {
    const vocab =
      names.length === 1 && vocabs.length === 1
        ? vocabs[0]
        : vocabs.find((v) => sameName(v.name, name));
    if (!vocab) {
      warn(
        t('No project vocabulary named "{name}" was created, so its entries were skipped.', {
          name,
        }),
      );
      continue;
    }
    const { items, fieldKeys } = planLexiconItems(
      build.lexicon.filter((e) => (e.vocabulary || DEFAULT_LEXICON) === name),
      { mint },
    );
    vocab.items.push(...items.map(({ id, form, metadata }) => ({ id, form, metadata })));
    const igt = vocab.config[IGT_NAMESPACE];
    igt.fields = mergeFields(igt.fields, fieldKeys);
  }

  const targets = resolveTargets(project, build);
  const documents = [];
  const media = [];
  for (const doc of build.documents) {
    const { document } = planBuiltDocument(doc, targets, {
      name: doc.name,
      metadata: doc.metadata,
      mint,
    });
    documents.push(document);
    if (doc.mediaBytes) {
      media.push({
        documentId: document.id,
        name: doc.name,
        file: new File([doc.mediaBytes], doc.mediaName || 'media'),
        prepare: true,
      });
    }
    for (const w of doc.warnings) warn(w, doc.name);
  }
  return {
    project,
    deletedDocuments: [],
    documents,
    media,
    warnings,
    results: { imported: documents.length },
  };
}
