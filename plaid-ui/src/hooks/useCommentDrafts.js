import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { setUnsavedDraft } from './useUnsavedDraft.js';
import { t, msg } from '../lib/i18n.js';

// What leaving asks about while a comment is typed and not yet saved.
const TYPED = msg('The comment you have typed');
const TYPED_SEVERAL = msg('comments you have typed');
// The leave question's own sentences for them.
const typedSaid = () => ({
  one: t('The comment you have typed is not saved. Leaving loses it.'),
  several: (n) => t('{n} comments you have typed are not saved. Leaving loses them.', { n }),
});

/** One text of a store's CommentDrafts: `[text or null, set(text, unsaved)]`. */
export const useCommentDraft = (drafts, key) => {
  const text = useSyncExternalStore(drafts.subscribe, () => drafts.get(key));
  const set = useCallback((next, unsaved) => drafts.set(key, next, unsaved), [drafts, key]);
  return [text, set];
};

// CommentDrafts -> how many screens hold it, and its entries in the leave
// question, one a text.
const held = new WeakMap();

const hold = (drafts) => {
  let entry = held.get(drafts);
  if (!entry) {
    entry = { screens: 0, tokens: [] };
    held.set(drafts, entry);
  }
  const { tokens } = entry;
  const register = () => {
    const n = drafts.unsaved;
    while (tokens.length < n) {
      const token = {};
      tokens.push(token);
      setUnsavedDraft(token, t(TYPED), t(TYPED_SEVERAL), typedSaid());
    }
    while (tokens.length > n) setUnsavedDraft(tokens.pop(), null);
  };
  entry.screens += 1;
  if (entry.screens === 1) {
    entry.release = drafts.subscribe(register);
    register();
  }
  return () => {
    entry.screens -= 1;
    if (entry.screens) return;
    // The last screen that could show them has gone, which was asked about.
    drafts.clear();
    entry.release();
  };
};

/**
 * Keep what is typed into a CommentStore's threads for as long as this screen
 * is up, its threads open or closed, and ask before leaving it. A new `scope`
 * (the tab open) is another screen.
 */
export const useHoldCommentDrafts = (store, scope) => {
  const drafts = store?.drafts;
  useEffect(() => (drafts ? hold(drafts) : undefined), [drafts, scope]);
};
