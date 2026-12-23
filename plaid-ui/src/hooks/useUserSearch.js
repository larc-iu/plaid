import { useEffect, useRef, useState } from 'react';

export const USER_SEARCH_LIMIT = 25;

// Search-to-add over the user directory (server-side ?q=), for the Access tab.
// The full roster is never fetched: it does not scale, and GET /users is admin-or-maintainer-gated. The search runs once
// the box is touched, an empty box browses the first page, and the ids in
// `excludeIds` (the people already on the list) and deactivated accounts,
// which core refuses a role, are dropped. A caller who may
// not browse the directory (403) gets `denied` rather than an error, and any
// other failure is `failed`, until a search is answered.
// `added()` after someone is added empties the box and puts focus back in it,
// where the control that added them, now gone from the results, had it.
export function useUserSearch({ client, excludeIds }) {
  const inputRef = useRef(null);
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [active, setActive] = useState(false);
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [denied, setDenied] = useState(false);
  const [failed, setFailed] = useState(false);
  const [capped, setCapped] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 250);
    return () => clearTimeout(t);
  }, [query]);

  // Keyed on the ids as text: a fresh array of the same people must not run
  // the search again.
  const excludeKey = excludeIds.join('\n');
  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const page = await client.users.listPage({
          q: debounced || undefined,
          limit: USER_SEARCH_LIMIT,
        });
        const entries = page.entries || [];
        const known = new Set(excludeKey ? excludeKey.split('\n') : []);
        if (!cancelled) {
          setResults(entries.filter((u) => !known.has(u.id) && !u.deactivatedAt));
          setDenied(false);
          setFailed(false);
          // A cursor back means the directory had more than the cap allowed.
          // Read it rather than counting the entries: the known ids are
          // dropped after the fetch, so a capped page can come back short.
          setCapped(Boolean(page.nextCursor));
        }
      } catch (err) {
        if (!cancelled) {
          setResults([]);
          setCapped(false);
          if (err?.status === 403) setDenied(true);
          else {
            setFailed(true);
            console.error('User search failed:', err);
          }
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [debounced, active, excludeKey, client]);

  return {
    query,
    setQuery,
    debounced,
    active,
    activate: () => setActive(true),
    inputRef,
    added: () => {
      setQuery('');
      inputRef.current?.focus();
    },
    results,
    loading,
    denied,
    failed,
    capped,
  };
}
