// The run of an import that makes a project, without a screen: the project
// set up from the wizard's input, the import record written the moment the
// project exists and named for each vocabulary setup makes, the engine run,
// then IGT's rules put in force and the record cleared (`finishImport`).
// useProjectImportRun runs this for the four wizards, and the fidelity
// drivers and the converter run it with no React. Relative imports only: the
// drivers run it from plain node.
//
//   runProjectImport({ client, kind, source, setupData, vocabId, requireVocab, run,
//                      onSetupProgress, onProjectCreated, shouldStop, setProgress })
//     -> { projectId, result, cleared }
//
// `result` is what `run` answered, with any warning `finishImport` gave that
// the run had not given already added to its `warnings`. `cleared` says
// whether the record was cleared. A failure throws, with the project id (if
// any) already passed to `onProjectCreated`.

import { executeProjectSetup } from '../components/projects/setup/executeSetup.js';
import {
  IGT_NAMESPACE,
  importRecord,
  markImportFinished,
  markImportStarted,
  recordImportEntries,
  recordImportVocab,
} from '../domain/igtConfig.js';
import { finishImport } from '../domain/importFinish.js';
import { ingestStructure, splitForIngest } from './ingest.js';

/**
 * @param {object} args
 * @param {object} args.client
 * @param {string} args.kind - the import record's kind ("FLEx")
 * @param {string|null} [args.source] - what the record names as the file
 * @param {object} args.setupData - the setup wizard's input
 * @param {string|null|((ctx: {projectId: string, setup: object}) => Promise<string|null>)} [args.vocabId]
 *   the lexicon the run writes into
 * @param {string|null} [args.requireVocab] - the error to raise when no lexicon is found
 * @param {(ctx: object) => Promise<object>} args.run - the engine, given
 *   `{projectId, vocabId, shouldStop, setProgress, onEntriesMade}`
 * @param {(pct: number, message: string) => void} [args.onSetupProgress]
 * @param {(projectId: string) => void} [args.onProjectCreated]
 * @param {() => boolean} [args.shouldStop]
 * @param {(progress: object) => void} [args.setProgress]
 * @returns {Promise<{projectId: string, result: object, cleared: boolean}>}
 */
export async function runProjectImport({
  client,
  kind,
  source = null,
  setupData,
  vocabId = null,
  requireVocab = null,
  run,
  onSetupProgress = undefined,
  onProjectCreated = () => {},
  shouldStop = () => false,
  setProgress = () => {},
}) {
  // The record as last written: each vocabulary setup makes joins it.
  let record = null;
  let created = null;
  const setup = await executeProjectSetup({
    client,
    isNewProject: true,
    resumeProjectId: null,
    setupData,
    onProgress: onSetupProgress,
    onProjectCreated: async (id) => {
      created = id;
      onProjectCreated(id);
      record = await markImportStarted(client, id, kind, source);
    },
    onVocabCreated: async (id) => {
      record = await recordImportVocab(client, created, record, id);
    },
  });
  if (setup.failures.length > 0) throw new Error(setup.failures.join('. '));
  const projectId = setup.projectId;
  const vocab = typeof vocabId === 'function' ? await vocabId({ projectId, setup }) : vocabId;
  if (requireVocab && !vocab) throw new Error(requireVocab);

  const ran = await run({
    projectId,
    vocabId: vocab,
    shouldStop,
    setProgress,
    // Entries made in a vocabulary this import did not make, counted on the
    // record as they are made: they stay whatever becomes of the run.
    onEntriesMade: async (vocabularyId, n) => {
      if (!n || record.vocabsMade.includes(vocabularyId)) return;
      record = await recordImportEntries(client, projectId, record, vocabularyId, n);
    },
  });
  const finished = await finishImport(client, projectId);
  const said = new Set(ran?.warnings || []);
  const more = finished.warnings.filter((w) => !said.has(w));
  const result = more.length ? { ...ran, warnings: [...(ran?.warnings || []), ...more] } : ran;
  return { projectId, result, cleared: finished.cleared };
}

/**
 * The run of a planned import that makes a project (`structure`, an import
 * structure whose project has a name, import/structure.js): sent to core by
 * `ingestStructure` under `operation`, in requests within `limits` (as
 * `ingestLimitsFor` gives them). A document too large for one request
 * refuses the run before anything is sent (DocumentTooLarge). One request
 * is the whole import, so a failure in it leaves nothing. A structure that
 * takes several carries the import record in the first, which is cleared
 * once the last has landed, so a failure part way leaves a project that
 * does not open, as `runProjectImport` does. `onProjectCreated` is told the
 * project as soon as the first request lands, in every case. The layers
 * hold IGT's rules from the request that made them, so there is nothing to
 * put in force afterwards. A stop once every document is written sends no
 * more recordings and finishes, saying how many were not added.
 *
 * Answers `{projectId, result, cleared}`, `result` being the structure's
 * `results` with `warnings` (the plan's, then the uploads'),
 * `recordingsAdded` and `stopped`.
 */
export async function runPlannedImport({
  client,
  kind,
  source = null,
  structure,
  operation,
  limits = undefined,
  onProjectCreated = () => {},
  onProgress = () => {},
  onWarning = () => {},
  shouldStop = () => false,
  mix = null,
  mixQuality = 'full',
}) {
  const parts = splitForIngest(structure, limits);
  const several = parts.length > 1;
  if (several) {
    const project = parts[0].project;
    parts[0] = {
      ...parts[0],
      project: {
        ...project,
        config: {
          ...project.config,
          [IGT_NAMESPACE]: { ...project.config?.[IGT_NAMESPACE], ...importRecord(kind, source) },
        },
      },
    };
  }
  for (const w of structure.warnings || []) onWarning(w.text, { document: w.document });
  let cleared = true;
  const ingested = await ingestStructure(client, structure, {
    operation,
    parts,
    onPart: (i) => {
      if (i === 0) onProjectCreated(structure.project.id);
    },
    onWritten: async () => {
      if (several) cleared = await markImportFinished(client, structure.project.id);
    },
    onProgress,
    onWarning,
    shouldStop,
    mix,
    mixQuality,
  });
  return {
    projectId: structure.project.id,
    result: {
      ...structure.results,
      recordingsAdded: (structure.results?.recordingsAdded ?? 0) + ingested.recordingsAdded,
      warnings: [...(structure.warnings || []).map((w) => w.text), ...ingested.warnings],
      stopped: ingested.stopped,
    },
    cleared,
  };
}
