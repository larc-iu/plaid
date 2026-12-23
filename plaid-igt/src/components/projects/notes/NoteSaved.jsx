import { useEffect, useState } from 'react';
import { t } from '@ui/lib/i18n.js';

// How long nothing is left to save before the page says so, longer than a pause
// between two words.
const QUIET_MS = 800;

/** "Saved" over a note, once what was changed on this page is. Nothing while
 * someone types, and nothing on a note only read. SaveStatus says what is slow
 * and NoteProblem what is refused. */
export const NoteSaved = ({ book, problem }) => {
  const { isSaving } = book;
  const [changed, setChanged] = useState(false);
  if (isSaving && !changed) setChanged(true);
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    if (isSaving) return undefined;
    const timer = setTimeout(() => setQuiet(true), QUIET_MS);
    return () => {
      clearTimeout(timer);
      setQuiet(false);
    };
  }, [isSaving]);
  if (!changed || !quiet || problem) return null;
  return (
    <span className="text-xs text-muted-foreground" data-saved>
      {t('Saved')}
    </span>
  );
};
