import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { countPattern } from './noteSearches.js';

const LOADING = { state: 'loading' };

/**
 * The live count of each of `patterns`: a map from a pattern to
 * { state: 'loading' }, { state: 'ok', total, unit, plan, byDoc } or
 * { state: 'error', error }. Each is asked for once, and again by `ask`.
 */
export const useNoteCounts = (client, project, layerInfo, patterns) => {
  const [counts, setCounts] = useState(() => new Map());
  const asked = useRef(new Set());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const ask = useCallback(
    (pattern) => {
      asked.current.add(pattern);
      const set = (count) => mounted.current && setCounts((m) => new Map(m).set(pattern, count));
      set(LOADING);
      countPattern(client, project, layerInfo, pattern, () => mounted.current).then(
        (count) => count && set({ state: 'ok', ...count }),
        (error) => set({ state: 'error', error }),
      );
    },
    [client, project, layerInfo],
  );

  useEffect(() => {
    for (const pattern of patterns) if (!asked.current.has(pattern)) ask(pattern);
  }, [patterns, ask]);

  const countFor = useCallback((pattern) => counts.get(pattern) ?? LOADING, [counts]);
  return useMemo(() => ({ countFor, ask }), [countFor, ask]);
};
