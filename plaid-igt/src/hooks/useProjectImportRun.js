import { useEffect, useRef, useState } from 'react';
import { markImportFinished } from '@/domain/igtConfig';
import { runPlannedImport } from '@/import/runProjectImport';
import { ImportCancelled } from '@/import/stamps';
import { notifyError, notifySuccess, notifyWarning, humanizeError } from '@/utils/feedback';
import { t } from '@ui/lib/i18n.js';
import { holdReload } from '@ui/lib/holdReload.js';

// The run of a project import, shared by the screens that make a project whole
// from what they read (FLEx, CLDF, the archive, Copy project). A screen shows
// its review, and then calls `start` with what differs: the import structure
// it planned. Everything around that is the same for all of them and lives
// here: the stages, the progress bar, the stop flag, and the
// finished-and-warnings toasts.
//
// A run with more than one request to send, rules to put in force or
// recordings carries an import record on the project it makes
// (runPlannedImport), removed once the whole run is over, so a run that
// stops, fails or is closed leaves a project that does not open
// (`readImportState`). Such a project is never finished: `unfinished` names
// it, and the screen offers to delete it (`clearUnfinished` once it is gone),
// after which `start` makes a new one. The record names each vocabulary the
// import made, for that Delete to take with the project. A whole run whose
// record clear keeps failing is done but `finishPending`, and `retryFinish`
// tries the clear again.
//
//   client, kind:  the app client and the record's kind ("FLEx")
//   notify:        false for a screen that says how the run went itself (Copy
//                  project): no toast at the end of a run
//   start({ source, planned, operation, limits, mix, mixQuality, onWarning, onProgress, explainError })
//     source:       what the record names as the file (or null)
//     planned:      makes the import structure (or a promise of it), sent by
//                   runPlannedImport under `operation` in requests of at most
//                   `limits` (ingestLimitsFor)
//     onProgress:   (event, setProgress) => void
//     explainError: (e) => the screen's own sentence for a refusal it knows,
//                   or null
//   `start` answers the run's result with `finishPending`, or null when the
//   run stopped or failed.

// How long the run waits before each further try of the record clear, in ms.
const RETRY_WAITS = [500, 1500, 3000];

export function useProjectImportRun({ client, kind, notify = true }) {
  const [stage, enterStage] = useState('pick'); // pick | parsing | review | running | done
  const [progress, setProgress] = useState(null); // import/progress.js's, or null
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
  // The run's Stop: an AbortController, new for each run.
  const stopRef = useRef(null);
  // Whether Stop was pressed and what it waits for is still out.
  const [stopping, setStopping] = useState(false);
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
    planned,
    operation,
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
    setProgress(null);
    setStopping(false);
    const { signal } = (stopRef.current = new AbortController());
    projectIdRef.current = null;
    setFinishPending(false);
    let name = null;
    try {
      const structure = await planned();
      name = structure.project.name ?? null;
      const ran = await runPlannedImport({
        client,
        kind,
        source,
        structure,
        operation,
        limits,
        onProjectCreated: (id) => {
          projectIdRef.current = id;
        },
        onProgress: (event) => onProgress(event, setProgress),
        onWarning,
        signal,
        mix,
        mixQuality,
      });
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
    setStopping(true);
    stopRef.current?.abort();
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
    stopping,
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
