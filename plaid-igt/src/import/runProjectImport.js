// The run of an import that makes a project, without a screen: the project
// set up from the wizard's input, the import record written the moment the
// project exists and named for each vocabulary setup makes, the engine run,
// then IGT's rules put in force and the record cleared (`finishImport`).
// The converter's tool runs it for a lexicon project. The wizards
// (useProjectImportRun) and the fidelity drivers send a planned import with
// runPlannedImport, below. Relative imports only: both run from plain node.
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
import { clientRules } from '../domain/igtConstraints.js';
import { isRecorded, rulesAfterInForce } from './rulesAfter.js';
import { signedInAs } from '../../../plaid-ui/src/lib/signedIn.js';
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
  // A warning is text or a message (plaid-convert/src/messages.js), each
  // made anew, so the two are matched by what they say.
  const sameAs = (w) => JSON.stringify(w);
  const said = new Set((ran?.warnings || []).map(sameAs));
  const more = finished.warnings.filter((w) => !said.has(sameAs(w)));
  const result = more.length ? { ...ran, warnings: [...(ran?.warnings || []), ...more] } : ran;
  return { projectId, result, cleared: finished.cleared };
}

/**
 * The run of a planned import that makes a project (`structure`, an import
 * structure whose project has a name, import/structure.js): sent to core by
 * `ingestStructure` under `operation`, in requests within `limits` (as
 * `ingestLimitsFor` gives them). A document too large for one request
 * refuses the run before anything is sent (DocumentTooLarge). One request
 * is the whole import, so a failure in it leaves nothing. A structure with
 * anything to do after its first request (more requests, `rulesAfter`,
 * recordings) carries the import record in the first, which is cleared
 * once the rules are in force and the recordings sent, so a failure or a
 * closed tab before then leaves a project that does not open, as
 * `runProjectImport` does. `onProjectCreated` is told the project as soon
 * as the first request lands, in every case. A stop (`signal` aborted) once
 * every document is written cuts off the recording going up, sends no more
 * and finishes, saying how many were not added.
 *
 * `onProgress` hears what ingestStructure tells, then `{phase: 'finish'}`.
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
  signal = undefined,
  mix = null,
  mixQuality = 'full',
}) {
  const parts = splitForIngest(structure, limits);
  // The record goes with the first request whenever anything is to be done
  // after it: a later request, rules to put in force, recordings to send. A
  // tab closed before that is done leaves a project that does not open and
  // is offered for Delete, as the old engines left one.
  const recorded = isRecorded(structure, parts);
  // The entries added to a vocabulary the plan does not make, as the record
  // counts them: what the first request writes, then each later request's
  // added once it lands (a lexicon cut across requests), so a run that
  // fails part way leaves a record true to what was written.
  const added = Object.keys(structure.results?.entriesAdded || {});
  let record = null;
  if (recorded) {
    parts[0] = withImportRecord(parts[0], kind, source, entriesIn(parts[0], added));
    record = parts[0].project.config[IGT_NAMESPACE].import;
  }
  for (const w of structure.warnings || []) onWarning(w.text, { document: w.document });
  let cleared = true;
  const ruleWarnings = [];
  const ingested = await ingestStructure(client, structure, {
    operation,
    parts,
    onPart: async (i) => {
      if (i === 0) onProjectCreated(structure.project.id);
      else if (record) {
        for (const [vocabId, n] of Object.entries(entriesIn(parts[i], added))) {
          record = await recordImportEntries(client, structure.project.id, record, vocabId, n);
        }
      }
    },
    onWritten: async () => {
      for (const w of await rulesAfterInForce(
        clientRules(client),
        structure.rulesAfter,
        () => client.projects.get(structure.project.id),
        { me: signedInAs() },
      )) {
        ruleWarnings.push(w);
        onWarning(w, { document: null });
      }
    },
    onProgress,
    onWarning,
    signal,
    mix,
    mixQuality,
  });
  // Cleared once the rules and the recordings are done, a stop during the
  // recordings included: the project is whole but for what was not sent.
  onProgress({ phase: 'finish' });
  if (recorded) cleared = await markImportFinished(client, structure.project.id);
  return {
    projectId: structure.project.id,
    result: {
      ...structure.results,
      recordingsAdded: (structure.results?.recordingsAdded ?? 0) + ingested.recordingsAdded,
      warnings: [
        ...(structure.warnings || []).map((w) => w.text),
        ...ruleWarnings,
        ...ingested.warnings,
      ],
      failures: ingested.failures,
      stopped: ingested.stopped,
    },
    cleared,
  };
}

/** The entries `part` adds to each of the vocabularies `ids`, `{vocabId: n}`, none for 0. */
const entriesIn = (part, ids) =>
  Object.fromEntries(
    (part.project?.vocabs || [])
      .filter((v) => ids.includes(v.id) && v.items?.length)
      .map((v) => [v.id, v.items.length]),
  );

/**
 * The first request of an import sent in several, `part`, carrying the
 * import record (R57) that names each vocabulary the plan makes and counts
 * the entries it adds to one it does not (`entriesAdded`), and each of
 * those vocabularies marked as importing into the project (R58), as
 * `markImportStarted` and `recordImportVocab` write them on the old path.
 * `markImportFinished` takes both off after the last request.
 */
function withImportRecord(part, kind, source, entriesAdded = null) {
  const { project } = part;
  const made = (project.vocabs || []).filter((v) => v.name);
  const record = importRecord(kind, source);
  record.import.vocabsMade = made.map((v) => v.id);
  // Entries made in a vocabulary the import did not make stay whatever
  // becomes of it, and a Delete says so (R58): those this request adds,
  // {vocabId: n}, later ones counted as they land.
  if (entriesAdded && Object.keys(entriesAdded).length) {
    record.import.entriesAdded = { ...entriesAdded };
  }
  return {
    ...part,
    project: {
      ...project,
      config: {
        ...project.config,
        [IGT_NAMESPACE]: { ...project.config?.[IGT_NAMESPACE], ...record },
      },
      ...(project.vocabs
        ? {
            vocabs: project.vocabs.map((v) =>
              v.name
                ? {
                    ...v,
                    config: {
                      ...v.config,
                      [IGT_NAMESPACE]: {
                        ...v.config?.[IGT_NAMESPACE],
                        import: { projectId: project.id },
                      },
                    },
                  }
                : v,
            ),
          }
        : {}),
    },
  };
}
