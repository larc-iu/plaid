import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useSavingGuard } from '@ui/hooks/useSavingGuard.js';
import { useSignInAgain } from '@ui/lib/signInAgain.js';
import { savedSearchesFor } from './savedSearches.js';

/** This person's saved searches in a project, read when the tab opens:
 * { saved, retryLoad }, `retryLoad` only when they could not be read. */
export const useSavedSearches = (client, userId, projectId) => {
  const saved = useMemo(
    () => savedSearchesFor(client, userId, projectId),
    [client, userId, projectId],
  );
  useSyncExternalStore(saved.subscribe, saved.getSnapshot);
  useSavingGuard(saved);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      await saved.load();
      setFailed(false);
    } catch (err) {
      console.error('Reading the saved searches failed:', err);
      setFailed(true);
    }
  }, [saved]);
  const signIn = useSignInAgain();
  useEffect(() => {
    saved.retry();
    load();
  }, [saved, load, signIn]);
  return { saved, retryLoad: failed ? load : null };
};
