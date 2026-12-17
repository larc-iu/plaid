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
 * @returns {{target, counts}}  `target` the project's vocabulary the entries
 *   go into, null for a new one, and `counts` `{entries, links}`, null while
 *   there is no gloss or the vocabulary is being read
 */
export function useImportVocabulary({ client, project, build, glossFields }) {
  const target = useMemo(() => vocabularyTarget(project), [project]);
  const [read, setRead] = useState(null);
  useEffect(() => {
    if (!target) return undefined;
    let cancelled = false;
    client.vocabLayers
      .get(target.id, true)
      .then((v) => !cancelled && setRead(v))
      .catch((e) => console.error('Could not read the vocabulary:', e));
    return () => {
      cancelled = true;
    };
  }, [client, target]);
  const key = glossFields.join('\u0000');
  const counts = useMemo(() => {
    if (!build || !glossFields.length || (target && read?.id !== target.id)) return null;
    const fields = vocabularyFields(build.schema.fields, project, glossFields, read);
    return analysisCounts(groupAnalysis(build.documents, { ...fields, existing: read?.items }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [build, key, project, target, read]);
  return { target, counts };
}
