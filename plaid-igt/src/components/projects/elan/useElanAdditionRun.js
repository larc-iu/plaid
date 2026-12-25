// The run of documents added to a project from annotation files: the run
// itself with its progress and its warnings, and what it made. Every file
// becomes a new document, also one imported before (the owner's ruling of
// 2026-12-20).
//
// Each run is planned against the project read as it starts
// (import/elan/plan.js planElanAddition), then sent in one request, or a few
// past the server's request size. A request that fails writes nothing, and
// a run that fails says which documents its requests wrote. Whether one was
// written is asked of the project, never of the answers alone: an answer can
// be lost on the way back. No unfinished
// import record is written: a project with a year of work in it must keep
// opening.

import { useRef, useState } from 'react';
import { holdReload } from '@ui/lib/holdReload.js';
import { holdRun } from '@ui/hooks/useSavingGuard.js';
import { notifyError, notifySuccess, humanizeError } from '@/utils/feedback';
import { ownVocabularies } from '@/import/analysisVocabulary';
import { doneForRetry, ELAN_OPERATION, planElanAddition } from '../../../import/elan/plan';
import { ingestLimitsFor, ingestStructure, splitForIngest } from '../../../import/ingest';
import { ImportCancelled } from '../../../import/stamps';
import { elanTally } from '../../../import/elan/tally';
import { mixFiles } from '@/domain/media/mixRecordings';
import { t } from '@ui/lib/i18n.js';

/**
 * The vocabulary of `project` the entries go into: the one the card showed
 * (`shown`, null for a new one), or the one a run here made since
 * (`ours`, the ids those runs planned). Refused where the project has it no
 * more, or has one the card did not show.
 */
function vocabularyInto(project, shown, ours) {
  const own = ownVocabularies(project);
  if (shown === null && !own.length) return null;
  const into = own.find((v) => (shown === null ? ours.has(v.id) : v.id === shown));
  if (!into) {
    throw new Error(
      t('The project’s vocabularies have changed. The Import card shows them as they are now.'),
    );
  }
  return into.id;
}

/**
 * @param client     the run's own client (useClientApart)
 * @param projectId  the project the documents go into
 * @param onProject  given the project as each run reads it and as it left it
 * @param limits     the server's limits (useServerLimits)
 */
export function useElanAdditionRun({ client, projectId, onProject, limits }) {
  // idle | running | done
  const [status, setStatus] = useState('idle');
  const [progress, setProgress] = useState(null);
  const [log, setLog] = useState([]);
  const [runError, setRunError] = useState(null);
  const [results, setResults] = useState(null);
  // The project could not be read again after the run: said quietly, the
  // import itself done.
  const [stale, setStale] = useState(false);
  // The documents the failed runs here sent, `{mapping, documents}`, with
  // the whole input of the build they ran: a retry of the same input does
  // not write those the project has twice (doneForRetry, B-H1).
  const sent = useRef(null);
  // The ids of the vocabularies the runs here planned.
  const ours = useRef(new Set());
  // The documents the runs of this screen made, `{id, name}` with the name
  // core stored, a failed run's included.
  const made = useRef([]);
  const stopRef = useRef(false);
  const running = status === 'running';

  /**
   * Run the import of `build`. `mapping` is the whole input of the build
   * (files, settings, options), which a retry compares.
   * `proposeServiceDefaults` for a project made empty for this import.
   * `vocabulary`, `{glossFields, entryFields, target}`, makes the
   * vocabulary from the analysis, into `target`, the id of the project's own
   * vocabulary the screen showed (null for a new one). `vocabularyRead` is
   * that vocabulary as the screen read it for its counts and list (read
   * again after a failed run): the run plans from it, so it writes what was
   * shown or, when the vocabulary changed since, nothing. Where the screen
   * could not read it, the run reads it, and stops where it cannot.
   */
  const start = async (input) => {
    // The new-version dialog waits while the run goes, and a reload or a
    // closed tab asks first, also once the page was left.
    const releases = [holdReload(), holdRun()];
    try {
      await runImport(input);
    } finally {
      releases.forEach((release) => release());
    }
  };

  const runImport = async ({
    build,
    mapping,
    mixQuality,
    proposeServiceDefaults = false,
    vocabulary = null,
    vocabularyRead = null,
  }) => {
    setStatus('running');
    setRunError(null);
    setStale(false);
    setLog([]);
    stopRef.current = false;
    // The names of the documents of the requests that landed.
    const landed = [];
    // The ids of the documents this run sends, once it sends any.
    let sending = null;
    let res;
    try {
      const snapshot = { project: await client.projects.get(projectId) };
      onProject(snapshot.project);
      // The vocabulary the entries go into, with its entries.
      const target = vocabulary
        ? vocabularyInto(snapshot.project, vocabulary.target, ours.current)
        : null;
      if (target) {
        snapshot.vocabularies = [
          vocabularyRead?.id === target
            ? vocabularyRead
            : await client.vocabLayers.get(target, true),
        ];
      }
      const before = doneForRetry(sent.current, mapping);
      const there = new Map(
        before.length ? (await client.projects.listDocuments(projectId)).map((d) => [d.id, d]) : [],
      );
      const done = before.filter((d) => there.has(d.id));
      for (const { id } of done) {
        if (!made.current.some((m) => m.id === id)) made.current.push(there.get(id));
      }
      const structure = planElanAddition(build, snapshot, {
        done,
        proposeServiceDefaults,
        vocabulary: vocabulary && { ...vocabulary, target },
      });
      const onWarning = (text, { document, failed = false }) =>
        setLog((l) => [...l, { text, document, failed }]);
      for (const w of structure.warnings) onWarning(w.text, w);
      const parts = splitForIngest(structure, ingestLimitsFor(limits));
      for (const v of structure.project.vocabs ?? []) ours.current.add(v.id);
      sending = new Set(structure.documents.map((d) => d.id));
      sent.current = {
        mapping,
        documents: [
          ...before,
          ...structure.documents.map((d, i) => ({ source: structure.sources[i], id: d.id })),
        ],
      };
      const ingested = await ingestStructure(client, structure, {
        operation: ELAN_OPERATION,
        parts,
        mix: mixFiles,
        mixQuality,
        shouldStop: () => stopRef.current,
        onWarning,
        onPart: (i, answer) => {
          for (const d of answer.documents || []) {
            landed.push(d.name);
            if (!made.current.some((m) => m.id === d.id)) made.current.push(d);
          }
        },
        onProgress: (p) => {
          if (p.phase === 'ingest') {
            setProgress({
              label: p.doc
                ? t('{doc}: {step} ({n, number}/{total, number})', {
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
              label: t('{doc}: {step} ({n, number}/{total, number})', {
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
        cause: e,
        message: humanizeError(e),
        // Every document the run wrote before it failed, by name, null
        // where that is not known.
        written: landed,
        // Stopped by the person, not broken.
        stopped: e instanceof ImportCancelled,
      });
      setStatus('idle');
      if (!(e instanceof ImportCancelled)) notifyError(humanizeError(e), t('Import failed'));
      // What the run left: the project, such as with the vocabulary it made,
      // which a retry adds to, and the documents it wrote, one whose answer
      // was lost among them.
      const written = (names) =>
        setRunError((now) => (now?.cause === e ? { ...now, written: names } : now));
      try {
        onProject(await client.projects.get(projectId));
        if (sending) {
          const documents = await client.projects.listDocuments(projectId);
          written(documents.filter((d) => sending.has(d.id)).map((d) => d.name));
        }
      } catch (err) {
        console.error('Could not read the project after the failed import:', err);
        if (sending && !landed.length && !(e instanceof ImportCancelled)) written(null);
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
