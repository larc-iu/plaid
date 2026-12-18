// The ELAN, Praat TextGrid and subtitle import as a function: what a build
// (buildElanBatch) makes in a project, as an import structure
// (import/structure.js), with nothing written. The two screens send it to
// core in one request or a few (import/ingest.js).
//
//   planElanProject(build, projectName)          a new project from the files
//   planElanAddition(build, snapshot, choices)   documents added to a project
//
// An addition is planned from a snapshot of the project as the screen read
// it: `{project, prior}`, the project (`projects.get`) and what earlier
// imports left in it (`priorImports`, stamps.js). What it writes on things
// that exist is written only if they still hold what the snapshot read
// (the languages and orthography cells are compared and set), and a
// document it replaces that is gone refuses it, so a project changed
// between the read and the write refuses the import rather than taking a
// guess at a merge.

import { requireMint } from '../mint.js';
import { message } from '../../../messages.js';
import { fieldRolesOf } from '../../domain/fieldInventory.js';
import { importStamp, withoutStamps } from '../stamps.js';
import { withElanTiers } from '../../../ui/domain/textDirection.js';
import { languagesToRecord } from '../projectLanguages.js';
import {
  planNewFields,
  planOrthographies,
  resolveIgtTargets,
  setupDataFor,
} from '../projectSetup.js';
import { planBuiltDocument, planNewProject } from '../projectPlan.js';
import { missingFields } from './fieldTargets.js';
import { proposeServiceFieldDefaults } from '../../domain/serviceFieldDefaults.js';
import { entryRolesByKey } from '../../domain/lexiconField.js';
import { ENTRY_ROLES } from '../../domain/vocabFields.js';
import {
  IGT_NAMESPACE,
  LEXICON_FIELD_KEY,
  SENTENCE_ROLES,
  readLexiconField,
  readScope,
  readVocabFields,
} from '../../domain/igtConfig.js';
import { sameConfig } from '../../../ui/domain/configCells.js';
import { seededVocabConfig } from '../flex/lexiconPlan.js';
import {
  groupAnalysis,
  morphemeLexiconFields,
  planEntries,
  vocabularyFields,
  vocabularyTarget,
} from '../analysisVocabulary.js';

/** The setup-wizard input a build implies. */
export function deriveSetupData(build, projectName) {
  return setupDataFor({
    projectName,
    orthographies: build.schema.orthographies,
    fields: build.schema.fields,
    // An .eaf says nothing about which words to skip, so the project gets the
    // rule every new project starts with.
    documentMetadata: build.schema.documentMetadata.map((m) => m.name),
  });
}

/**
 * The files a failed run finished, `{ mapping, sources }`, as the `done` of a
 * retry: only while the retry runs with the same mapping (roles, field names,
 * where each sentence tier's text comes from, files) and the same choice for
 * files imported before, since a changed one would make those documents
 * differently.
 */
export const doneForRetry = (finished, mapping) =>
  finished && JSON.stringify(finished.mapping) === JSON.stringify(mapping) ? finished.sources : [];

/** The audit label and reference an ELAN import is filed under. */
// i18n-ignore: an audit label, stored on the server
export const ELAN_OPERATION = { label: 'Import ELAN corpus', kind: 'import', ref: 'format:elan' };

/**
 * The languages the tier names declare: the transcription tier's writing
 * system and, for glosses and translations, the language of the sentence
 * field whose stored role is the translation when the tiers name its
 * language, else of the first sentence field they name one for. `project`
 * is the project the import writes into, planned or read.
 */
const languagesOf = (build, project) => {
  const sentFields = build.schema.fields.filter((f) => f.scope === 'Sentence' && f.lang);
  const sentenceRoles = fieldRolesOf(project).Sentence ?? {};
  const metaField =
    sentFields.find((f) => sentenceRoles[f.name] === SENTENCE_ROLES.TRANSLATION) ?? sentFields[0];
  return languagesToRecord(project.config, {
    object: build.schema.baselineLang ?? null,
    meta: metaField?.lang ?? null,
  });
};

const emptyResults = () => ({
  imported: 0,
  skipped: 0,
  redone: 0,
  copied: 0,
  done: 0,
  recordingsAdded: 0,
  recordingsUnused: 0,
});

/**
 * The documents of `build` under `targets`, with what each earlier import
 * left settled by `priorMode` ('skip', 'replace' or 'copy'). `done` are the
 * source ids a failed run of the screen already finished, kept whatever
 * `priorMode` says. Fills `out` (`documents`, `deletedDocuments`, `media`,
 * `warnings`, `results`).
 */
function planDocuments(build, targets, out, { prior, priorMode, done, mint, planned = [] }) {
  const warn = (text, document = null) => out.warnings.push({ text, document });
  for (const w of build.warnings) warn(w);
  // The names of the documents written, for the losses said after them.
  const written = new Set();
  for (const doc of build.documents) {
    if (done.includes(doc.id)) {
      out.results.done += 1;
      continue;
    }
    const existing = prior?.find(doc.id) ?? null;
    // Core names the copy "Name (2)".
    const copy = priorMode === 'copy' && !!existing;
    if (existing && !copy) {
      if (priorMode !== 'replace') {
        out.results.skipped += 1;
        // The recording chosen for a file whose document is kept goes to that
        // document when it has none, and is left alone when it has one.
        const has = doc.mediaFile || doc.mediaTracks?.length >= 2;
        if (has && existing.mediaUrl) out.results.recordingsUnused += 1;
        else if (has) {
          out.media.push({
            documentId: existing.id,
            name: doc.name,
            file: doc.mediaFile,
            tracks: doc.mediaTracks,
            existing: true,
          });
        }
        continue;
      }
      out.deletedDocuments.push(existing.id);
      out.results.redone += 1;
    }
    const { document, alignmentsSkipped } = planBuiltDocument(doc, targets, {
      name: doc.name,
      // A copy's metadata is the file's own less any key named like one of
      // the import's marks (an .eaf header property may be), which would let
      // a later run take the copy for a document it made.
      metadata: copy
        ? withoutStamps(doc.metadata)
        : (id) => importStamp(withElanTiers(doc.metadata, doc.importTiers), doc.id, id),
      mint,
    });
    out.documents.push(document);
    out.sources.push(doc.id);
    planned.push({ doc, document });
    if (alignmentsSkipped) {
      warn(
        message(
          '"{name}": {n} aligned segments were skipped. This project is not set up for time alignment.',
          { name: doc.name, n: alignmentsSkipped },
        ),
        doc.name,
      );
    }
    if (doc.mediaFile || doc.mediaTracks?.length >= 2) {
      out.media.push({
        documentId: document.id,
        name: doc.name,
        file: doc.mediaFile,
        tracks: doc.mediaTracks,
      });
    }
    written.add(doc.name);
    if (copy) out.results.copied += 1;
    else out.results.imported += 1;
  }
  // The documents' losses one line for each kind, as Review showed them
  // before the run (build.losses), those of a document it writes. A line of
  // one document is that document's, of several the corpus's, naming them.
  for (const line of build.losses ?? []) {
    if (!line.documents.some((name) => written.has(name))) continue;
    out.warnings.push({
      text: line.text,
      document: line.documents.length === 1 ? line.documents[0] : null,
      documents: line.documents,
    });
  }
}

/**
 * A new project from the files: the project setup would make for the
 * build's schema, named `projectName`, with every document in it.
 * Answers an import structure with `media`, `warnings` (`{text, document}`)
 * and `results`, the tally the screens show. `sentenceLinks` is
 * planNewProject's.
 */
export function planElanProject(build, projectName, { mint, sentenceLinks } = {}) {
  requireMint(mint, 'planElanProject');
  const project = planNewProject(deriveSetupData(build, projectName), { mint, sentenceLinks });
  const languages = languagesOf(build, project);
  if (languages) project.config[IGT_NAMESPACE].languages = languages;
  const targets = resolveIgtTargets(project, build.schema.fields);
  const out = {
    project,
    deletedDocuments: [],
    documents: [],
    sources: [],
    media: [],
    warnings: [],
    results: emptyResults(),
  };
  planDocuments(build, targets, out, { prior: null, priorMode: 'skip', done: [], mint });
  return out;
}

/**
 * A new project with no documents, named `projectName`, as an ELAN import
 * makes one before its files are read: the project setup makes, with no
 * fields, orthographies or document metadata but what the files will add
 * (planElanAddition). `mint` and `sentenceLinks` as planElanProject's.
 */
export const planEmptyElanProject = (projectName, options) =>
  planElanProject(
    {
      schema: { orthographies: [], fields: [], documentMetadata: [] },
      documents: [],
      warnings: [],
    },
    projectName,
    options,
  );

/**
 * Documents added to the project `snapshot.project` from the files: the
 * fields and orthographies the build names that the project lacks, the
 * document metadata it does not list, the languages when the project names
 * none, with `proposeServiceDefaults` (a project made empty for this
 * import) the service defaults its new fields propose, and each document, with what an
 * earlier import of the same file left (`snapshot.prior`) kept, replaced or
 * copied as `priorMode` says. `done` as in `planDocuments`.
 */
export function planElanAddition(
  build,
  snapshot,
  { priorMode = 'skip', done = [], mint, proposeServiceDefaults = false, vocabulary = null } = {},
) {
  requireMint(mint, 'planElanAddition');
  const read = snapshot.project;
  // The vocabulary from the analysis: the gloss fields, the vocabulary the
  // entries go into and the keys they fill, decided before the fields are.
  const glossFields = vocabulary?.glossFields?.length ? vocabulary.glossFields : null;
  const target = glossFields ? vocabularyTarget(read) : null;
  const targetRead = target ? (snapshot.vocabularies || []).find((v) => v.id === target.id) : null;
  if (target && !targetRead) throw new Error(`The vocabulary ${target.id} was not read.`);
  const vocabFields = glossFields
    ? vocabularyFields(read, targetRead, {
        glossFields,
        entryFields: vocabulary.entryFields ?? [],
      })
    : null;
  // The entry key each field chosen as the gloss or as kept once per entry
  // is tied to: a new one as it is made, one the project has when it is not.
  const tieOf = new Map(
    vocabFields
      ? [
          ...vocabFields.entryFields.map(({ name, key }) => [name, key]),
          ...vocabFields.glossFields.map((name) => [name, vocabFields.glossKey]),
        ]
      : [],
  );
  const added = planNewFields(
    read,
    missingFields(read, build.schema.fields).map((f) =>
      f.scope === 'Morpheme' && tieOf.has(f.name) ? { ...f, lexiconField: tieOf.get(f.name) } : f,
    ),
    { mint },
  );
  const stored = vocabFields ? morphemeLexiconFields(read) : {};
  const ties = new Map([...tieOf].filter(([name, key]) => name in stored && stored[name] !== key));
  const orthographies = planOrthographies(read, build.schema.orthographies);
  // The project as it will stand: the snapshot with the new fields under
  // their parents, which is what the documents' targets are read off.
  const after = withFields(read, added);
  const setConfig = [];
  // The metadata the documents carry, listed after what the project lists.
  const listed = read.config?.[IGT_NAMESPACE]?.documentMetadata;
  const have = new Set((listed ?? []).map((m) => m?.name));
  const unlisted = build.schema.documentMetadata.filter((m) => !have.has(m.name));
  if (unlisted.length) {
    setConfig.push({
      namespace: IGT_NAMESPACE,
      key: 'documentMetadata',
      value: [...(listed ?? []), ...unlisted.map((m) => ({ name: m.name }))],
      expected: listed ?? null,
    });
  }
  // A project made empty for this import gets the service defaults its new
  // fields propose, as a project setup makes them, unless it has some.
  // Documents added to any other project write none.
  const defaults = read.config?.[IGT_NAMESPACE]?.serviceDefaults;
  if (proposeServiceDefaults && defaults == null && added.length) {
    const proposed = proposeServiceFieldDefaults(
      added.map(({ field, layer }) => ({
        name: field.name,
        scope: field.scope,
        id: layer.id,
        lexiconField: field.lexiconField ?? null,
        sentenceRole: field.sentenceRole ?? null,
      })),
      entryRolesByKey(read.vocabs),
    );
    if (Object.keys(proposed).length) {
      setConfig.push({
        namespace: IGT_NAMESPACE,
        key: 'serviceDefaults',
        value: proposed,
        expected: null,
      });
    }
  }
  const languages = languagesOf(build, after);
  if (languages) {
    setConfig.push({
      namespace: IGT_NAMESPACE,
      key: 'languages',
      value: languages,
      expected: read.config?.[IGT_NAMESPACE]?.languages ?? null,
    });
  }
  const project = {
    id: read.id,
    setConfig,
    textLayers: additionLayers(read, added, orthographies, ties),
  };
  const targets = resolveIgtTargets(after, build.schema.fields);
  const out = {
    project,
    deletedDocuments: [],
    documents: [],
    sources: [],
    media: [],
    warnings: [],
    results: emptyResults(),
    added: { fields: added.map((a) => a.layer.name), orthographies: orthographies?.missing ?? [] },
  };
  const planned = [];
  planDocuments(build, targets, out, { prior: snapshot.prior, priorMode, done, mint, planned });
  if (vocabFields) planVocabulary(out, planned, targets, { read, targetRead, vocabFields, mint });
  return out;
}

/**
 * The vocabulary from the documents' own analysis (analysisVocabulary.js)
 * into `out`: its entries into the vocabulary `targetRead` (as
 * `vocabLayers.get(id, true)` read it, refused whole if it changed since),
 * or into a new one named after the project when it has none of its own,
 * and a link from each morpheme to its entry in each planned document.
 * `results.entries` counts the entries made, `results.links` the links.
 */
function planVocabulary(out, planned, targets, { read, targetRead, vocabFields, mint }) {
  const groups = groupAnalysis(
    planned.map((p) => p.doc),
    { ...vocabFields, existing: targetRead?.items ?? null },
  );
  out.results.entries = 0;
  out.results.links = 0;
  if (!groups.length) return;
  const { glossKey } = vocabFields;
  const { items, itemOf } = planEntries(groups, { glossKey, mint });
  // The morphemes of each planned document, in the order they were built.
  const morphemeIds = planned.map(
    ({ document }) =>
      (document.textLayers?.[0]?.tokenLayers || [])
        .find((l) => l.id === targets.morphemeLayerId)
        ?.tokens.map((tok) => tok.id) ?? [],
  );
  const byDocument = planned.map(() => []);
  for (const g of groups) {
    for (const use of g.uses) byDocument[use.document].push([use.morpheme, itemOf.get(g.key)]);
  }
  byDocument.forEach((uses, i) => {
    if (!uses.length) return;
    const { document } = planned[i];
    document.vocabLinks = uses
      .sort((a, b) => a[0] - b[0])
      .map(([at, item]) => ({ id: mint(), vocabItem: item, tokens: [morphemeIds[i][at]] }));
    out.results.links += uses.length;
  });
  out.results.entries = items.length;
  // The keys the entries fill that the vocabulary does not declare, added
  // to its field list (a new one's as it starts).
  const seeded = targetRead ? null : seededVocabConfig();
  const before = targetRead ? readVocabFields(targetRead.config) : seeded.fields;
  const fields = { ...(before ?? {}) };
  const declare = (key, role = null) => {
    if (key && !(key in fields)) fields[key] = { inline: true, ...(role ? { role } : {}) };
  };
  declare(glossKey, ENTRY_ROLES.GLOSS);
  for (const { key } of vocabFields.entryFields) {
    if (items.some((it) => key in it.metadata)) declare(key);
  }
  if (!targetRead) {
    out.project.vocabs = [
      {
        id: mint(),
        name: read.name,
        config: { [IGT_NAMESPACE]: { tagsets: seeded.tagsets, fields } },
        items,
      },
    ];
    return;
  }
  const vocab = {
    id: targetRead.id,
    ...(targetRead.timeModified ? { expected: { timeModified: targetRead.timeModified } } : {}),
    ...(items.length ? { items } : {}),
    ...(sameConfig(before ?? {}, fields)
      ? {}
      : {
          setConfig: [
            { namespace: IGT_NAMESPACE, key: 'fields', value: fields, expected: before ?? null },
          ],
        }),
  };
  if (items.length || vocab.setConfig) out.project.vocabs = [vocab];
  // The entries already there that the links name, for a reader of the plan
  // with no server.
  const named = new Set(groups.filter((g) => g.item).map((g) => g.item));
  const known = (targetRead.items || []).filter((it) => named.has(it.id));
  if (known.length) {
    out.knownItems = known.map((it) => ({
      id: it.id,
      form: it.form,
      vocab: targetRead.id,
      ...(it.metadata ? { metadata: it.metadata } : {}),
    }));
  }
}

/** `project` with each of `added` (`planNewFields`) under its parent. */
function withFields(project, added) {
  return {
    ...project,
    textLayers: (project.textLayers || []).map((tl) => ({
      ...tl,
      tokenLayers: (tl.tokenLayers || []).map((kl) => ({
        ...kl,
        spanLayers: [
          ...(kl.spanLayers || []),
          ...added.filter((a) => a.parentLayerId === kl.id).map((a) => a.layer),
        ],
      })),
    })),
  };
}

/**
 * The existing layers an addition writes under or on, named by id: the new
 * fields' parents with the fields, the word layer with its orthography list
 * when one is added, and the morpheme fields named in `ties` (a gloss or a
 * part of speech the project has, by name) with their Lexicon field set to
 * the key `ties` gives.
 */
function additionLayers(project, added, orthographies, ties = new Map()) {
  const out = [];
  for (const tl of project.textLayers || []) {
    const tokenLayers = [];
    for (const kl of tl.tokenLayers || []) {
      const tied = (kl.spanLayers || [])
        .filter((sl) => readScope(sl.config) === 'Morpheme' && ties.has(sl.name))
        .map((sl) => ({
          id: sl.id,
          setConfig: [
            {
              namespace: IGT_NAMESPACE,
              key: LEXICON_FIELD_KEY,
              value: ties.get(sl.name),
              expected: readLexiconField(sl.config),
            },
          ],
        }));
      const spanLayers = [
        ...tied,
        ...added.filter((a) => a.parentLayerId === kl.id).map((a) => a.layer),
      ];
      const orth = orthographies?.layerId === kl.id ? orthographies : null;
      if (!spanLayers.length && !orth) continue;
      tokenLayers.push({
        id: kl.id,
        ...(orth
          ? {
              setConfig: [
                {
                  namespace: IGT_NAMESPACE,
                  key: 'orthographies',
                  value: orth.value,
                  expected: orth.expected,
                },
              ],
            }
          : {}),
        spanLayers,
      });
    }
    if (tokenLayers.length) out.push({ id: tl.id, tokenLayers });
  }
  return out;
}
