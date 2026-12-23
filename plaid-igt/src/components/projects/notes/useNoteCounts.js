import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { countPattern } from './noteSearches.js';

const LOADING = { state: 'loading' };

/**
 * The live count of each of `patterns`: a map from a pattern to
 * { state: 'loading' }, { state: 'ok', total, unit, plan, byDoc } or
 * { state: 'error', error }. Each is asked for once, again by `ask`, and all of
 * them again when `applied` changes.
 */
export const useNoteCounts = (client, project, layerInfo, patterns, applied) => {
  const [counts, setCounts] = useState(() => new Map());
  // The last asking of each pattern, whose answer alone is shown.
  const asked = useRef(new Map());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const ask = useCallback(
    (pattern) => {
      const mine = {};
      asked.current.set(pattern, mine);
      const set = (count) =>
        mounted.current &&
        asked.current.get(pattern) === mine &&
        setCounts((m) => new Map(m).set(pattern, count));
      set(LOADING);
      countPattern(client, project, layerInfo, pattern, () => mounted.current).then(
        (count) => count && set({ state: 'ok', ...count }),
        (error) => set({ state: 'error', error }),
      );
    },
    [client, project, layerInfo],
  );

  const askedAt = useRef(applied);
  useEffect(() => {
    if (askedAt.current !== applied) asked.current.clear();
    askedAt.current = applied;
    for (const pattern of patterns) if (!asked.current.has(pattern)) ask(pattern);
  }, [patterns, ask, applied]);

  const countFor = useCallback((pattern) => counts.get(pattern) ?? LOADING, [counts]);
  return useMemo(() => ({ countFor, ask }), [countFor, ask]);
};
