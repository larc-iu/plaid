// The lexicon half of an importer that is not about its format.
//
// Three importers plan vocabulary entries (FLEx, CLDF, the archive). Each
// stamps its own source key on what it makes, so an import into a lexicon that
// already holds an entry finds it. What they share lives here: the archive's
// key, finding the entries a key already names, and the lexicons an import may
// add to.

import { canManageVocabulary } from '../../ui/domain/permissions.js';
import { vocabImporting } from '../domain/igtConfig.js';

/**
 * The key the archive import stamps on an entry it made, the archive item id.
 * Bookkeeping, not the project's data: the archive export strips it.
 */
export const NATIVE_ITEM_KEY = 'nativeImportId';

/** Map<source key value, item id> over the items stamped with `sourceKey`. */
export function itemsBySourceKey(items, sourceKey) {
  const byKey = new Map();
  for (const item of items || []) {
    const key = item.metadata?.[sourceKey];
    if (key) byKey.set(key, item.id);
  }
  return byKey;
}

/**
 * The vocabularies an import may add entries to: those whose project (from
 * `projects`, the user's `projects.list()` with role lists) the user
 * maintains, since the import also writes the vocabulary's fields. One an
 * unfinished import made takes no entries (R58).
 */
export const maintainedLexicons = (vocabs, projects, user) => {
  const homes = new Map((projects || []).map((p) => [p.id, p]));
  return (vocabs || []).filter(
    (v) => canManageVocabulary(v, homes.get(v.project) ?? null, user) && !vocabImporting(v.config),
  );
};
