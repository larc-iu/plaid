import { useEffect, useRef, useState } from 'react';
import { markImportFinished } from '@/domain/igtConfig';
import { runPlannedImport, runProjectImport } from '@/import/runProjectImport';
import { ImportCancelled } from '@/import/stamps';
import { notifyError, notifySuccess, notifyWarning, humanizeError } from '@/utils/feedback';
import { t } from '@ui/lib/i18n.js';
import { holdReload } from '@ui/lib/holdReload.js';

// The run of a project import, shared by the four wizards that make a project
// from a file (FLEx, CLDF, ELAN, the archive). A wizard reads its file, shows
// a review, and then calls `start` with what differs: the setup-wizard input
// its file implies and the engine call. Everything around that is the same
// for all of them and lives here: the stages, the progress bar, the stop
// flag, the import record on the project, and the finished-and-warnings
// toasts.
//
// The record goes on the project the moment it exists and is removed once
// the whole run is over, so a run that stops, fails or is closed leaves a
// project that does not open (`readImportState`). Such a project is never
// finished: `unfinished` names it, and the screen offers to delete it
// (`clearUnfinished` once it is gone), after which `start` makes a new one.
// The record names each vocabulary setup made, as soon as it exists, for that
// Delete to take with the project. A record that cannot be written stops the
// import there. A whole run whose record clear keeps failing is done but
// `finishPending`, and `retryFinish` tries the clear again.
//
//   client, kind:  the app client and the record's kind ("FLEx")
//   notify:        false for a screen that says how the run went itself (Copy
//                  project): no toast at the end of a run
//   start({ source, setupData, setupShare, vocabId, requireVocab, run })
//   start({ source, planned, operation, limits, mix, mixQuality, onWarning, onProgress, explainError })
//     the run of a planned import instead (runPlannedImport): `planned()`
//     makes the import structure (or a promise of it), sent under `operation` in requests of at
//     most `limits` (ingestLimitsFor), with progress told to
//     `onProgress(event, setProgress)`. `explainError(e)` gives the screen's
//     own sentence for a refusal it knows, or null.
//     source:       what the record names as the file (or null)
//     setupData:    the setup-wizard input, or a function that makes it
//     setupShare:   how much of the bar setup takes, 0.15 unless said
//     vocabId:      the lexicon the run writes into: an id, null, or an async
//                   function of { projectId, setup }
//     requireVocab: the error to raise when no lexicon could be found
//     run:          ({ projectId, vocabId, shouldStop, setProgress,
//                   onEntriesMade }) => the engine's result, with `imported`
//                   and maybe `warnings`. `onEntriesMade(vocabId, n)` is
//                   awaited after each chunk of entries the engine makes.
//   `start` answers the run's result with `finishPending`, or null when the
//   run stopped or failed.
// How long the run waits before each further try of the record clear, in ms.
const RETRY_WAITS = [500, 1500, 3000];

export function useProjectImportRun({ client, kind, notify = true }) {
  const [stage, enterStage] = useState('pick'); // pick | parsing | review | running | done
  const [progress, setProgress] = useState(null); // {label, pct} | null
  const [runError, setRunError] = useState(null);
  // Whether that error was the Stop button rather than a failure. The run
  // knows; the screen must not have to guess it from the wording.
  const [stopped, setStopped] = useState(false);
  const [results, setResults] = useState(null);
  // The project the run made: the one to open once it is done, and the one
  // left unfinished when it stops.
  const projectIdRef = useRef(null);
  const [unfinished, setUnfinished] = useState(null); // {id, name} | null
  // A whole run whose record could not be cleared: the project holds
  // everything and does not open until the clear lands.
  const [finishPending, setFinishPending] = useState(false);
  const stopRef = useRef(false);
  // The new-version dialog waits while the run goes.
  const running = stage === 'running';
  useEffect(() => (running ? holdReload() : undefined), [running]);

  // Reading another file leaves how the last one's run ended behind.
  const setStage = (next) => {
    if (next === 'parsing') {
      setRunError(null);
      setStopped(false);
    }
    enterStage(next);
  };

  const start = async ({
    source = null,
    setupData,
    setupShare = 0.15,
    vocabId = null,
    requireVocab = null,
    run,
    planned = null,
    operation = null,
    limits = undefined,
    mix = null,
    mixQuality = 'full',
    onWarning = () => {},
    onProgress = () => {},
    // The screen's own sentence for a refusal it knows, else null for the
    // general one (humanizeError).
    explainError = () => null,
  }) => {
    setStage('running');
    setRunError(null);
    setStopped(false);
    setUnfinished(null);
    stopRef.current = false;
    projectIdRef.current = null;
    setFinishPending(false);
    let name = null;
    try {
      const onProjectCreated = (id) => {
        projectIdRef.current = id;
      };
      let ran;
      if (planned) {
        const structure = await planned();
        name = structure.project.name ?? null;
        ran = await runPlannedImport({
          client,
          kind,
          source,
          structure,
          operation,
          limits,
          onProjectCreated,
          onProgress: (event) => onProgress(event, setProgress),
          onWarning,
          shouldStop: () => stopRef.current,
          mix,
          mixQuality,
        });
      } else {
        const data = typeof setupData === 'function' ? setupData() : setupData;
        name = data?.basicInfo?.projectName ?? null;
        ran = await runProjectImport({
          client,
          kind,
          source,
          setupData: data,
          vocabId,
          requireVocab,
          run,
          onSetupProgress: (pct, msg) => setProgress({ label: msg, pct: pct * setupShare }),
          onProjectCreated,
          shouldStop: () => stopRef.current,
          setProgress,
        });
      }
      const { projectId, result: res, cleared: clearedFirst } = ran;
      projectIdRef.current = projectId;
      // The import is whole whatever this answers: the clear is tried again,
      // and failing that the screen offers to try once more, never Delete.
      const cleared = clearedFirst || (await clearAgain(projectId));
      setFinishPending(!cleared);
      setResults(res);
      setStage('done');
      const warnings = res.warnings?.length ?? 0;
      const failures = res.failures?.length ?? 0;
      if (!notify) {
        // The screen says it.
      } else if (!cleared) {
        notifyError(t('The import finished but could not be marked done.'), t('Import finished'));
      } else if (failures) {
        // A recording not added: the import went through, but not all of it.
        notifyError(
          t('Imported with {n, plural, one {# failure} other {# failures}}.', { n: failures }),
          t('Import finished'),
        );
      } else if (warnings) {
        notifyWarning(
          t('Imported with {n, plural, one {# warning} other {# warnings}}.', { n: warnings }),
          t('Import finished'),
        );
      } else {
        notifySuccess(
          t('Imported {n, plural, one {# document} other {# documents}}.', { n: res.imported }),
          t('Import complete'),
        );
      }
      // `finishPending` here too: the state is not seen by the caller's await.
      return { ...res, finishPending: !cleared };
    } catch (e) {
      const cancelled = e instanceof ImportCancelled;
      if (!cancelled) console.error(`${kind} import failed:`, e);
      const said = (!cancelled && explainError(e)) || humanizeError(e);
      setRunError(said);
      setStopped(cancelled);
      if (projectIdRef.current) {
        setUnfinished({ id: projectIdRef.current, name });
      }
      setStage('review');
      if (!cancelled && notify) notifyError(said, t('Failed to import'));
      return null;
    }
  };

  const stop = () => {
    stopRef.current = true;
  };

  // The record clear at the end of a whole run, tried again after a pause.
  const clearAgain = async (projectId) => {
    for (const wait of RETRY_WAITS) {
      await new Promise((r) => setTimeout(r, wait));
      if (await markImportFinished(client, projectId)) return true;
    }
    return false;
  };

  // "Try again" after a whole run whose record could not be cleared.
  const retryFinish = async () => {
    const cleared = await markImportFinished(client, projectIdRef.current);
    setFinishPending(!cleared);
    if (!cleared) notifyError(t('The import could not be marked done.'), t('Try again'));
    return cleared;
  };

  // The unfinished project is gone: the next `start` makes a new one.
  const clearUnfinished = () => {
    projectIdRef.current = null;
    setUnfinished(null);
    setRunError(null);
    setStopped(false);
  };

  return {
    stage,
    setStage,
    progress,
    setProgress,
    runError,
    stopped,
    results,
    projectIdRef,
    unfinished,
    clearUnfinished,
    finishPending,
    retryFinish,
    stop,
    start,
  };
}
