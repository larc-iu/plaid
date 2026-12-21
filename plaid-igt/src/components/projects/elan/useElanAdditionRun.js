// The run of documents added to a project from annotation files: the run
// itself with its progress and its warnings, and what it made. Every file
// becomes a new document, also one imported before (the owner's ruling of
// 2026-12-20).
//
// The run is planned against the project as the screen read it
// (import/elan/plan.js planElanAddition), then sent in one request, or a few
// past the server's request size. A request that fails writes nothing, and
// a run that fails says which documents its requests wrote. No unfinished
// import record is written: a project with a year of work in it must keep
// opening.

import { useEffect, useRef, useState } from 'react';
import { holdReload } from '@ui/lib/holdReload.js';
import { notifyError, notifySuccess, humanizeError } from '@/utils/feedback';
import { doneForRetry, ELAN_OPERATION, planElanAddition } from '../../../import/elan/plan';
import { ingestLimitsFor, ingestStructure, splitForIngest } from '../../../import/ingest';
import { ImportCancelled } from '../../../import/stamps';
import { elanTally } from '../../../import/elan/tally';
import { mixFiles } from '@/domain/media/mixRecordings';
import { t } from '@ui/lib/i18n.js';

/**
 * @param client     the run's own client (useClientApart)
 * @param projectId  the project the documents go into
 * @param project    the project as the screen read it, null until it is
 * @param onProject  given the project as the run left it
 * @param limits     the server's limits (useServerLimits)
 */
export function useElanAdditionRun({ client, projectId, project, onProject, limits }) {
  // idle | running | done
  const [status, setStatus] = useState('idle');
  const [progress, setProgress] = useState(null);
  const [log, setLog] = useState([]);
  const [runError, setRunError] = useState(null);
  const [results, setResults] = useState(null);
  // The project could not be read again after the run: said quietly, the
  // import itself done.
  const [stale, setStale] = useState(false);
  // The files a failed run here finished, with the whole input of the build
  // it ran: a retry of the same input does not write them twice
  // (doneForRetry, B-H1).
  const [finished, setFinished] = useState(null);
  // The documents the runs of this screen made, `{id, name}` with the name
  // core stored, a failed run's included.
  const made = useRef([]);
  const stopRef = useRef(false);
  // The new-version dialog waits while the run goes.
  const running = status === 'running';
  useEffect(() => (running ? holdReload() : undefined), [running]);

  /**
   * Run the import of `build`. `mapping` is the whole input of the build
   * (files, settings, options), which a retry compares.
   * `proposeServiceDefaults` for a project made empty for this import.
   * `vocabulary`, `{glossFields, entryFields, target}`, makes the
   * vocabulary from the analysis, into `target`, the id of the project's own
   * vocabulary the screen showed (null for a new one). `vocabularyRead` is
   * that vocabulary as the screen read it for its counts and list (read
   * again after a failed run): the run plans from it, so it writes what was
   * shown or, when the vocabulary changed since, nothing.
   */
  const start = async ({
    build,
    mapping,
    mixQuality,
    proposeServiceDefaults = false,
    vocabulary = null,
    vocabularyRead = null,
  }) => {
    // A retry reads the project afresh.
    const retrying = !!runError;
    setStatus('running');
    setRunError(null);
    setStale(false);
    setLog([]);
    stopRef.current = false;
    // The documents of the requests that landed, by source id and name.
    const landed = [];
    let res;
    try {
      const snapshot = {
        project: retrying ? await client.projects.get(projectId) : project,
      };
      // The vocabulary the entries go into, with its entries.
      const target = vocabulary?.target ?? null;
      if (target) {
        snapshot.vocabularies = [
          vocabularyRead?.id === target
            ? vocabularyRead
            : await client.vocabLayers.get(target, true),
        ];
      }
      const structure = planElanAddition(build, snapshot, {
        done: doneForRetry(finished, mapping),
        proposeServiceDefaults,
        vocabulary,
      });
      const onWarning = (text, { document, failed = false }) =>
        setLog((l) => [...l, { text, document, failed }]);
      for (const w of structure.warnings) onWarning(w.text, w);
      const sourceOf = new Map(structure.documents.map((d, i) => [d.id, structure.sources[i]]));
      const ingested = await ingestStructure(client, structure, {
        operation: ELAN_OPERATION,
        parts: splitForIngest(structure, ingestLimitsFor(limits)),
        mix: mixFiles,
        mixQuality,
        shouldStop: () => stopRef.current,
        onWarning,
        onPart: (i, answer) => {
          for (const d of answer.documents || []) {
            landed.push({ source: sourceOf.get(d.id), name: d.name });
            if (!made.current.some((m) => m.id === d.id)) made.current.push(d);
          }
        },
        onProgress: (p) => {
          if (p.phase === 'ingest') {
            setProgress({
              label: p.doc
                ? t('{doc}: {step} ({n}/{total})', {
                    doc: p.doc,
                    step: t(p.step),
                    n: p.part + 1,
                    total: p.parts,
                  })
                : t('Importing documents'),
              pct: 10 + (p.part / p.parts) * 75,
            });
          } else if (p.phase === 'media') {
            const n = (p.index ?? 0) + 1;
            setProgress({
              label: t('{doc}: {step} ({n}/{total})', {
                doc: p.doc,
                step: t(p.step),
                n,
                total: p.total,
              }),
              pct: 85 + (n / p.total) * 15,
            });
          }
        },
      });
      res = {
        ...structure.results,
        // The names of the documents it made, and those a failed run here
        // made before it.
        documents: made.current.map((d) => d.name),
        warnings: [...structure.warnings.map((w) => w.text), ...ingested.warnings],
        failures: ingested.failures,
      };
    } catch (e) {
      console.error('ELAN import failed:', e);
      setRunError({
        message: humanizeError(e),
        // Every document the run wrote before it failed, by name.
        written: landed.map((x) => x.name),
        // Stopped by the person, not broken.
        stopped: e instanceof ImportCancelled,
      });
      if (landed.length) {
        const before = doneForRetry(finished, mapping);
        setFinished({ mapping, sources: [...before, ...landed.map((x) => x.source)] });
      }
      setStatus('idle');
      if (!(e instanceof ImportCancelled)) notifyError(humanizeError(e), t('Import failed'));
      // The project as the requests that landed left it, such as with the
      // vocabulary they made, which a retry adds to.
      if (landed.length) {
        try {
          onProject(await client.projects.get(projectId));
        } catch (err) {
          console.error('Could not read the project after the failed import:', err);
        }
      }
      return;
    }
    setResults(res);
    setStatus('done');
    if (res.failures.length) {
      // A recording not added: the documents went in, not all of it.
      notifyError(
        t('{n, plural, one {# recording not added.} other {# recordings not added.}}', {
          n: res.failures.length,
        }),
        t('Import finished'),
      );
    } else {
      notifySuccess(elanTally(res), t('Import complete'));
    }
    // The project as this run left it (its new fields, the languages it
    // recorded), outside the run: a failed read is no failed import (B-H11).
    try {
      onProject(await client.projects.get(projectId));
    } catch (e) {
      console.error('Could not read the project after the import:', e);
      setStale(true);
    }
  };

  return {
    status,
    running,
    progress,
    log,
    runError,
    results,
    stale,
    start,
    stop: () => {
      stopRef.current = true;
    },
  };
}
