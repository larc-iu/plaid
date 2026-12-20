// The run of documents added to a project from annotation files: what earlier
// imports left in the project, the choice of keeping, replacing or copying
// those files, the run itself with its progress and its warnings, and what
// it made. Shared by the ELAN wizard and the screen for Praat TextGrids and
// subtitles, which differ only in how the mapping is chosen.
//
// The run is planned against the project as the screen read it
// (import/elan/plan.js planElanAddition), then sent in one request, or a few
// past the server's request size. A request that fails writes nothing. No
// unfinished-import record is written: a project with a year of work in it
// must keep opening. A run that stops removes the document it was making.

import { useEffect, useRef, useState } from 'react';
import { holdReload } from '@ui/lib/holdReload.js';
import { notifyError, notifySuccess, humanizeError } from '@/utils/feedback';
import { doneForRetry, ELAN_OPERATION, planElanAddition } from '../../../import/elan/plan';
import { ingestLimitsFor, ingestStructure, splitForIngest } from '../../../import/ingest';
import { ImportCancelled, priorImports, rereadPriorImports } from '../../../import/stamps';
import { elanTally } from '../../../import/elan/tally';
import { vocabularyTarget } from '../../../import/analysisVocabulary';
import { mixFiles } from '@/domain/media/mixRecordings';
import { t } from '@ui/lib/i18n.js';

/**
 * @param client     the run's own client (useClientApart)
 * @param projectId  the project the documents go into
 * @param project    the project as the screen read it, null until it is
 * @param onProject  given the project as the run left it
 * @param files      the batch's parsed files, for which were imported before
 * @param limits     the server's limits (useServerLimits)
 */
export function useElanAdditionRun({ client, projectId, project, onProject, files, limits }) {
  // idle | running | done
  const [status, setStatus] = useState('idle');
  const [progress, setProgress] = useState(null);
  const [log, setLog] = useState([]);
  const [runError, setRunError] = useState(null);
  const [results, setResults] = useState(null);
  // What earlier runs already imported, by .eaf file name, and what happens
  // to a file an earlier run finished: 'skip', 'replace' or 'copy'.
  const [prior, setPrior] = useState(null);
  const [priorMode, setPriorMode] = useState('skip');
  // The files a failed run here finished, with the mapping it ran with. A
  // retry with the same mapping keeps their documents, so Add copies does not
  // copy them twice (doneForRetry).
  const [finished, setFinished] = useState(null);
  // The documents the runs of this screen made, `{id, name}` with the name
  // core stored ("Story 1 (2)" for a copy), a failed run's included.
  const made = useRef([]);
  const stopRef = useRef(false);
  // The new-version dialog waits while the run goes.
  const running = status === 'running';
  useEffect(() => (running ? holdReload() : undefined), [running]);

  // The same listing the run itself needs, read once here so the screen can
  // name what is already imported and hand it over rather than pay twice.
  useEffect(() => {
    if (!project) return undefined;
    let cancelled = false;
    priorImports(client, projectId)
      .then((p) => !cancelled && setPrior(p))
      .catch((err) => console.error('Could not read what is already imported:', err));
    return () => {
      cancelled = true;
    };
  }, [client, projectId, project]);

  // Files an earlier import brought in, by .eaf file name, which is what a
  // document's mark holds. Null until the listing is read, so no row claims
  // "new" on a guess.
  const imported = prior
    ? new Map(
        (files ?? []).flatMap((eaf) => {
          const existing = prior.find(eaf.fileName);
          return existing ? [[eaf.fileName, existing]] : [];
        }),
      )
    : null;

  // The copies of those documents in the project, by .eaf file name, which
  // no import replaces: said beside the file.
  const copies = prior
    ? new Map(
        (files ?? []).flatMap((eaf) => {
          const list = prior.copiesOf?.(eaf.fileName) ?? [];
          return list.length ? [[eaf.fileName, list]] : [];
        }),
      )
    : null;

  // Which of those documents were edited in Plaid since the import made
  // them, by document id: a document whose newest audit entry is not the one
  // that made it. Read only while Replace is chosen, which deletes them.
  const [edited, setEdited] = useState(new Map());
  const replacing = priorMode === 'replace' && status !== 'running';
  const priorIds = imported ? [...new Set([...imported.values()].map((d) => d.id))] : [];
  const priorKey = replacing ? priorIds.join('\u0000') : '';
  useEffect(() => {
    if (!priorKey) return undefined;
    let cancelled = false;
    const ids = priorKey.split('\u0000').filter((id) => !edited.has(id));
    Promise.all(
      ids.map(async (id) => {
        const [first, last] = await Promise.all([
          client.documents.auditPage(id, { order: 'asc', limit: 1, opsLimit: 1 }),
          client.documents.auditPage(id, { order: 'desc', limit: 1, opsLimit: 1 }),
        ]);
        // The import's writes are one operation, one entry of the log.
        const entry = (page) => page.entries?.[0]?.groupId ?? page.entries?.[0]?.id ?? null;
        const made = entry(first);
        const latest = entry(last);
        return [id, !!made && !!latest && made !== latest];
      }),
    )
      .then((read) => !cancelled && setEdited((was) => new Map([...was, ...read])))
      .catch((err) => console.error('Could not read the documents’ edits:', err));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, priorKey]);

  /**
   * Run the import of `build`. `mapping` is what the build was made with
   * (roles, field names, text sources, files), which a retry compares.
   * `proposeServiceDefaults` for a project made empty for this import.
   * `vocabulary`, `{glossFields}`, makes the vocabulary from the analysis,
   * into the project's own as read now.
   */
  const start = async ({
    build,
    mapping,
    mixQuality,
    proposeServiceDefaults = false,
    vocabulary = null,
  }) => {
    const withMode = { ...mapping, priorMode };
    // A retry reads the project afresh: the screen's listing may not have
    // caught up with what the stopped run made.
    const retrying = !!runError;
    setStatus('running');
    setRunError(null);
    setLog([]);
    stopRef.current = false;
    // The documents of the requests that landed, by source id, for a retry.
    const landed = [];
    // The documents that replace earlier ones, `{source, name}`, so a run
    // that stops says which were replaced and which were not (RP36 H2).
    let replacing = [];
    try {
      // What the run is planned against: the project and what earlier
      // imports left in it, as read. A change made since refuses the run.
      // A listing the screen has not finished reading is read here.
      const snapshot = {
        project: retrying ? await client.projects.get(projectId) : project,
        prior: retrying || !prior ? await priorImports(client, projectId) : prior,
      };
      // The vocabulary the entries go into, with its entries, read now.
      const target = vocabulary ? vocabularyTarget(snapshot.project) : null;
      if (target) snapshot.vocabularies = [await client.vocabLayers.get(target.id, true)];
      const structure = planElanAddition(build, snapshot, {
        priorMode,
        done: doneForRetry(finished, withMode),
        proposeServiceDefaults,
        vocabulary,
      });
      const onWarning = (text, { document, failed = false }) =>
        setLog((l) => [...l, { text, document, failed }]);
      for (const w of structure.warnings) onWarning(w.text, w);
      const sourceOf = new Map(structure.documents.map((d, i) => [d.id, structure.sources[i]]));
      replacing = structure.documents
        .filter((d) => structure.replaces?.[d.id]?.length)
        .map((d) => ({ source: sourceOf.get(d.id), name: d.name }));
      const ingested = await ingestStructure(client, structure, {
        operation: ELAN_OPERATION,
        parts: splitForIngest(structure, ingestLimitsFor(limits)),
        mix: mixFiles,
        mixQuality,
        shouldStop: () => stopRef.current,
        onWarning,
        onPart: (i, answer) => {
          for (const d of answer.documents || []) {
            landed.push(sourceOf.get(d.id));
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
      // The project as this run left it (its new fields for the pickers, the
      // languages it recorded) and what is now imported, so a next run from
      // this screen plans from them rather than from the read before.
      onProject(await client.projects.get(projectId));
      rereadPriorImports(client, projectId, setPrior);
      const res = {
        ...structure.results,
        recordingsAdded: structure.results.recordingsAdded + ingested.recordingsAdded,
        // The names of the documents it made, and those a failed run here
        // made before it.
        documents: made.current.map((d) => d.name),
        warnings: [...structure.warnings.map((w) => w.text), ...ingested.warnings],
        failures: ingested.failures,
      };
      setResults(res);
      setStatus('done');
      if (res.failures.length) {
        // A recording not added: the documents went in, not all of it.
        notifyError(
          t('Imported with {n, plural, one {# failure} other {# failures}}.', {
            n: res.failures.length,
          }),
          t('Import finished'),
        );
      } else {
        // The changes on import are on the page, counted as it counts them:
        // the toast says what was made, never a count of its own.
        notifySuccess(elanTally(res), t('Import complete'));
      }
    } catch (e) {
      console.error('ELAN import failed:', e);
      const done = new Set(landed);
      setRunError({
        message: humanizeError(e),
        landed: landed.length,
        replaced: replacing.filter((x) => done.has(x.source)).map((x) => x.name),
        notReplaced: replacing.filter((x) => !done.has(x.source)).map((x) => x.name),
      });
      if (landed.length) {
        const before = doneForRetry(finished, withMode);
        setFinished({ mapping: withMode, sources: [...before, ...landed] });
      }
      setStatus('idle');
      // What the run made before it stopped is in the project now, and a
      // retry has to see it there rather than make it again.
      rereadPriorImports(client, projectId, setPrior);
      if (!(e instanceof ImportCancelled)) notifyError(humanizeError(e), t('Failed to import'));
    }
  };

  return {
    status,
    running,
    progress,
    log,
    runError,
    results,
    imported,
    /** The copies of the documents of files imported before, by file name. */
    copies,
    /** Whether each document Replace would delete was edited since its import, by id, once read. */
    edited,
    priorMode,
    setPriorMode,
    start,
    stop: () => {
      stopRef.current = true;
    },
  };
}
