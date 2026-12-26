// The vocabulary an ELAN import makes from its own analysis, as the review
// shows it: the vocabulary the entries go into (the project's own, read with
// its entries, or a new one), how many entries the import would make and
// how many morphemes it would link to entries already there, and the list
// of those entries (import/analysisVocabulary.js, import/elan/preview.js).
// The counts and the list come from one grouping of one read, and the run
// plans from the same read and the same vocabulary (useElanAdditionRun).

import { useEffect, useMemo, useState } from 'react';
import {
  analysisCounts,
  groupAnalysis,
  ownVocabularies,
  vocabularyFields,
  vocabularyTarget,
} from '@/import/analysisVocabulary';
import { vocabularyPreview } from '@/import/elan/preview';

/**
 * @param client  the screen's client
 * @param project  the project as the screen read it
 * @param build  what the answers build, or null
 * @param glossFields  the names of the fields answered as the gloss
 * @param entryFields  the names of the fields kept once per vocabulary entry
 * @param again  read the vocabulary again whenever this changes (a failed run)
 * @returns {{target, choices, choose, read, counts, preview, reading, failed, retry}}
 *   `target` the project's vocabulary the entries go into, null for a new
 *   one, `choices` the project's own vocabularies (a menu where there are
 *   two or more), `choose` given the id of one of them, `read` the target as
 *   read with its entries, `counts` `{entries, links}` and `preview`
 *   (vocabularyPreview), both null while there is no gloss or the
 *   vocabulary is being read or could not be, `reading` while it is being
 *   read for a gloss, `failed` when it could not be, and `retry()` reads it
 *   again
 */
export function useImportVocabulary({
  client,
  project,
  build,
  glossFields,
  entryFields,
  again = null,
}) {
  const choices = useMemo(() => ownVocabularies(project), [project]);
  const [chosen, choose] = useState(null);
  const target = useMemo(
    () => choices.find((v) => v.id === chosen) ?? vocabularyTarget(project),
    [choices, chosen, project],
  );
  const [read, setRead] = useState(null);
  const [failed, setFailed] = useState(null);
  const [tries, setTries] = useState(0);
  // By the target's id, so the project read again as a run starts keeps the
  // read the card shows and the run plans from.
  const targetId = target?.id ?? null;
  useEffect(() => {
    if (!targetId) return undefined;
    let cancelled = false;
    setRead(null);
    setFailed(null);
    client.vocabLayers
      .get(targetId, true)
      .then((v) => !cancelled && setRead(v))
      .catch((e) => {
        console.error('Could not read the vocabulary:', e);
        if (!cancelled) setFailed(targetId);
      });
    return () => {
      cancelled = true;
    };
  }, [client, targetId, again, tries]);
  const key = [...glossFields, '', ...entryFields].join('\u0000');
  const wanted = !!build && glossFields.length > 0;
  // A read of another vocabulary than the target counts for nothing.
  const current = target && read?.id === target.id ? read : null;
  const missing = !!target && !current;
  const plan = useMemo(() => {
    if (!wanted || missing) return null;
    const fields = vocabularyFields(project, current, { glossFields, entryFields });
    const groups = groupAnalysis(build.documents, { ...fields, existing: current?.items });
    return {
      counts: analysisCounts(groups),
      preview: vocabularyPreview(groups, {
        glossKey: fields.glossKey,
        existing: current?.items ?? null,
      }),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [build, key, project, current, wanted]);
  const unread = wanted && missing && failed === target?.id;
  return {
    target,
    choices,
    choose,
    read: current,
    counts: plan?.counts ?? null,
    preview: plan?.preview ?? null,
    reading: wanted && missing && !unread,
    failed: unread,
    retry: () => setTries((n) => n + 1),
  };
}
