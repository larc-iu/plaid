// The converter's server entry: an export of a project a Plaid server holds,
// an import of files into a new project on one, and a snapshot of a project
// read from one, each the way the app's screens do it, through a client
// (plaid-client-js) the caller passes. It stays in the repository for its
// scripts and tests, which import this file: it is not built and not in the
// published package. Everything they decide is in src/: a review
// (importers.js) says what to send, and the preset and the formats are
// convert.js's.
//
// It runs Plaid IGT's own export and import runs, so, unlike the main entry
// (index.js), it reaches the rest of the repository: plaid-igt, plaid-ui
// and the client. Importing it runs what those modules run when imported:
// plaid-ui's language layer starts i18next in English, the only language
// the tool speaks, and the client's write queue listens for a page being
// hidden. The boundary test exempts this file and what it reaches by name,
// and the main entry does not import it.
//
// Its answers are in English, as the main entry's are (shown.js).

import { uuidv7 } from '../../plaid-client-js/src/ids.js';
import { runExport } from '../../plaid-igt/src/export/runExport.js';
import { runFlexImport } from '../../plaid-igt/src/import/flex/run.js';
import { runArchiveImport } from '../../plaid-igt/src/import/native/run.js';
import { runPlannedImport, runProjectImport } from '../../plaid-igt/src/import/runProjectImport.js';
import { bulkAddTable } from '../../plaid-igt/src/import/vocabBulkWrite.js';
import {
  CLDF_IMPORT_KIND,
  CLDF_OPERATION,
  cldfSource,
  planCldfProject,
} from '../../plaid-igt/src/import/cldf/plan.js';
import { ELAN_IMPORT_KIND } from '../../plaid-igt/src/import/elan/session.js';
import { ELAN_OPERATION } from '../../plaid-igt/src/import/elan/plan.js';
import { ingestLimitsFor } from '../../plaid-igt/src/import/ingestParts.js';
import { EXPORTS, presetFor, unknownFormat } from '../src/convert.js';
import {
  lexiconSetup,
  messagesOf,
  planWarnings,
  readSource,
  reviewSource,
} from '../src/importers.js';
import { ChoiceError } from '../src/choices.js';
import { joined } from '../src/messages.js';
import { clock, noExportedAt, shown } from './shown.js';

/**
 * Export project `projectId` on `client` as format `to`, with the preset the
 * Export screen makes for it, `options` laid over the preset's own, stamped
 * with `now` (an ISO time, the clock's unless given).
 * Returns `{files: [{name, bytes}], warnings}`, the warnings in English.
 */
export async function exportProject(client, projectId, to, args = {}) {
  noExportedAt(args, 'exportProject');
  const { options = {}, onProgress, now = clock() } = args;
  if (!EXPORTS[to]) throw new Error(unknownFormat(to));
  const project = await client.projects.get(projectId);
  const out = await runExport({
    client,
    project,
    preset: presetFor(project, to, options),
    scope: { type: 'project' },
    onProgress,
    exportedAt: now,
  });
  return {
    files: [{ name: out.filename, bytes: new Uint8Array(await out.blob.arrayBuffer()) }],
    warnings: shown(out.warnings ?? []),
  };
}

/**
 * Setup's progress (a share and a sentence) as an import progress event,
 * `{phase: 'setup', pct, message}`. The engines' own events follow it:
 * `{phase: 'lexicon', done, total}`, `{phase: 'document', doc, step, index,
 * total, within}` and `{phase: 'done', ...}`, as each engine reports them.
 */
const setupProgress = (onProgress) =>
  onProgress ? (pct, message) => onProgress({ phase: 'setup', pct, message }) : undefined;

/** Run a lexicon project's setup on `client`, `fill` given the new vocabulary. */
const withNewLexicon = (client, projectName, vocabName, fill, onProgress) =>
  runProjectImport({
    client,
    onSetupProgress: setupProgress(onProgress),
    // The converter's own: no screen makes such a project. Stored, and
    // cleared at the end of the run.
    kind: 'Lexicon table',
    setupData: lexiconSetup(projectName, vocabName),
    vocabId: async ({ setup }) => setup.resources.vocabularies?.[0]?.id ?? null,
    requireVocab: 'The vocabulary this import writes into is not on the project.',
    run: async ({ vocabId }) => fill(await client.vocabLayers.get(vocabId, true)),
  });

// What a run of `structure` said: its plan's warnings, which `result` opens
// with, as the converter says them (planWarnings), then the run's own.
const runWarnings = (structure, result) => {
  const planned = planWarnings(structure);
  return [...planned, ...(result?.warnings ?? []).slice(planned.length)];
};

// Each review's `send` (importers.js) run on `client` as its screen runs it.
const SENDS = {
  flex: async (client, { source, plan }, { onProgress }) => {
    const structure = plan();
    const { projectId, result } = await runFlexImport({
      client,
      source,
      plan: structure,
      sourceName: source.sourceName,
      onProgress,
    });
    const warnings = runWarnings(structure, result);
    return { projectId, warnings, notRead: messagesOf(warnings) };
  },
  cldf: async (client, { dataset, build, name }, { onProgress }) => {
    const structure = planCldfProject(build, name);
    const { projectId, result } = await runPlannedImport({
      client,
      kind: CLDF_IMPORT_KIND,
      source: cldfSource(dataset),
      structure,
      operation: CLDF_OPERATION,
      limits: ingestLimitsFor(await client.server.limits()),
      onProgress,
    });
    const warnings = [...(dataset.warnings || []), ...runWarnings(structure, result)];
    return { projectId, warnings, notRead: messagesOf(warnings) };
  },
  elan: async (client, { plan }, { onProgress }) => {
    const structure = plan();
    const { projectId, result } = await runPlannedImport({
      client,
      kind: ELAN_IMPORT_KIND,
      structure,
      operation: ELAN_OPERATION,
      limits: ingestLimitsFor(await client.server.limits()),
      onProgress,
    });
    const warnings = runWarnings(structure, result);
    return { projectId, warnings, notRead: messagesOf(warnings) };
  },
  native: async (client, { archive, name }, { onProgress }) => {
    const { projectId, result } = await runArchiveImport({
      client,
      archive,
      projectName: name,
      onProgress,
    });
    const warnings = result?.warnings ?? [];
    return { projectId, warnings, notRead: messagesOf(warnings) };
  },
  lexicon: async (client, { name, lexicon, rows, answers, outcome }, { onProgress }) => {
    let added = null;
    const { projectId } = await withNewLexicon(
      client,
      name,
      lexicon,
      async (vocabulary) => {
        added = await bulkAddTable(client, { vocabulary, rows, answers });
        return { warnings: [] };
      },
      onProgress,
    );
    // The rows' counts and the note are the review's already, made by the
    // same plan over the same new vocabulary.
    return { projectId, warnings: outcome(added).warnings, notRead: [], notes: [] };
  },
};

/**
 * Send what `review` (reviewSource) planned to `client` as its screen sends
 * it: `{projectId, warnings, notRead, notes?}`.
 */
const sendReview = (review, client, { onProgress } = {}) =>
  SENDS[review.send.via](client, review.send, { onProgress });

/**
 * Import `files` as format `from` into a new project on `client`, with
 * `choices` (as `describe` gives them) over the screen's suggestions.
 * Refuses what the screen would not import. Answers `{projectId, warnings,
 * notes, notRead}`, each message in English.
 */
export async function importFiles(client, { from, files, choices = {} }) {
  const source = await readSource(from, files);
  const review = reviewSource(source, {
    choices,
    limits: await client.server.limits(),
    mint: uuidv7,
  });
  if (review.problems.length) throw new ChoiceError(joined(review.problems, '\n'));
  const imported = await sendReview(review, client);
  return shown({
    projectId: imported.projectId,
    warnings: imported.warnings,
    notes: [...review.notes, ...(imported.notes ?? [])],
    notRead: [...review.notRead, ...imported.notRead],
  });
}
