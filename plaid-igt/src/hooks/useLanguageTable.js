import { useEffect, useState } from 'react';
import { loadLanguageTable } from '@/domain/languageTable';

/**
 * Glottolog's languages, loaded the first time `wanted` is true (or `load()`
 * is called), else null.
 */
export const useLanguageTable = (wanted = false) => {
  const [rows, setRows] = useState(null);
  const [asked, setAsked] = useState(false);
  const want = wanted || asked;
  useEffect(() => {
    if (!want || rows) return undefined;
    let live = true;
    // A table that fails to load leaves a plain input: nothing to suggest.
    loadLanguageTable().then(
      (loaded) => live && setRows(loaded),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [want, rows]);
  return { rows, load: () => setAsked(true) };
};
