// The vocabulary an ELAN import makes from its own analysis, as the review
// shows it: the vocabulary the entries go into (the project's own, read with
// its entries, or a new one) and how many entries the import would make and
// how many morphemes it would link to entries already there
// (import/analysisVocabulary.js). The run plans the same from a fresh read.

import { useEffect, useMemo, useState } from 'react';
import {
  analysisCounts,
  groupAnalysis,
  vocabularyFields,
  vocabularyTarget,
} from '@/import/analysisVocabulary';

/**
 * @param client  the screen's client
 * @param project  the project as the screen read it
 * @param build  what the answers build, or null
 * @param glossFields  the names of the fields answered as the gloss
 * @param entryFields  the names of the fields kept once per vocabulary entry
 * @returns {{target, counts, reading, failed}}  `target` the project's
 *   vocabulary the entries go into, null for a new one, `counts`
 *   `{entries, links}`, null while there is no gloss or the vocabulary is
 *   being read or could not be, `reading` while it is being read for a
 *   gloss, and `failed` when it could not be
 */
export function useImportVocabulary({ client, project, build, glossFields, entryFields }) {
  const target = useMemo(() => vocabularyTarget(project), [project]);
  const [read, setRead] = useState(null);
  const [failed, setFailed] = useState(null);
  useEffect(() => {
    if (!target) return undefined;
    let cancelled = false;
    setFailed(null);
    client.vocabLayers
      .get(target.id, true)
      .then((v) => !cancelled && setRead(v))
      .catch((e) => {
        console.error('Could not read the vocabulary:', e);
        if (!cancelled) setFailed(target.id);
      });
    return () => {
      cancelled = true;
    };
  }, [client, target]);
  const key = [...glossFields, '', ...entryFields].join('\u0000');
  const wanted = !!build && glossFields.length > 0;
  const missing = !!target && read?.id !== target.id;
  const counts = useMemo(() => {
    if (!wanted || missing) return null;
    const fields = vocabularyFields(project, read, { glossFields, entryFields });
    return analysisCounts(groupAnalysis(build.documents, { ...fields, existing: read?.items }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [build, key, project, target, read]);
  const unread = wanted && missing && failed === target?.id;
  return { target, counts, reading: wanted && missing && !unread, failed: unread };
}
