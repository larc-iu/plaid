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
import { IGT_NAMESPACE, SENTENCE_ROLES } from '../../domain/igtConfig.js';
import { fieldRolesOf } from '../../domain/fieldInventory.js';
import { importStamp, withoutStamps } from '../stamps.js';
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
function planDocuments(build, targets, out, { prior, priorMode, done, mint }) {
  const warn = (text, document = null) => out.warnings.push({ text, document });
  for (const w of build.warnings) warn(w);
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
      metadata: copy ? withoutStamps(doc.metadata) : (id) => importStamp(doc.metadata, doc.id, id),
      mint,
    });
    out.documents.push(document);
    out.sources.push(doc.id);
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
    for (const w of doc.warnings) warn(w, doc.name);
    if (copy) out.results.copied += 1;
    else out.results.imported += 1;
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
  { priorMode = 'skip', done = [], mint, proposeServiceDefaults = false } = {},
) {
  requireMint(mint, 'planElanAddition');
  const read = snapshot.project;
  const added = planNewFields(read, missingFields(read, build.schema.fields), { mint });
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
    textLayers: additionLayers(read, added, orthographies),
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
  planDocuments(build, targets, out, { prior: snapshot.prior, priorMode, done, mint });
  return out;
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
 * fields' parents with the fields, and the word layer with its orthography
 * list when one is added.
 */
function additionLayers(project, added, orthographies) {
  const out = [];
  for (const tl of project.textLayers || []) {
    const tokenLayers = [];
    for (const kl of tl.tokenLayers || []) {
      const spanLayers = added.filter((a) => a.parentLayerId === kl.id).map((a) => a.layer);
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
