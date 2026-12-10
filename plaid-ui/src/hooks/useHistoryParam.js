import { useCallback, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';

// The history entry open on a screen with a History rail, kept in the URL
// (`?history=<entry id>`), and how it is shown (nothing for the state after
// it, `?historyView=changes` for what it changed). So a link can open an
// entry (a job's page links to what it changed in each document), a reload
// keeps it, and Back steps out of it.
//
// The screen keeps its own selection, which an async read settles, and this
// keeps the two in step without a loop. Whichever of them moved since the last
// render is the one that is followed:
// - the URL moved (a link, Back, a pasted address): `open(id)` is asked to
//   select that entry, or nothing for null. It reads what it needs and selects
//   it, or calls `clear()` when there is no such entry.
// - the selection moved on its own (a restore left the past, a read failed and
//   put the old entry back, the rail was closed): the URL is set to it, in
//   place, since the reader did not ask for an address.
// A pick in the rail moves both at once (`select(id)` beside the screen's own
// select), which pushes a history entry, as opening any detail does.
//
// `ready`: false until the screen can select anything (its document loaded).
// A new entry always opens on the state after it: picking one drops the view.
const HISTORY_PARAM = 'history';
const HISTORY_VIEW_PARAM = 'historyView';

const write = (prev, id) => {
  const next = new URLSearchParams(prev);
  if (id) next.set(HISTORY_PARAM, id);
  else next.delete(HISTORY_PARAM);
  next.delete(HISTORY_VIEW_PARAM);
  return next;
};

export function useHistoryParam({ selectedId, ready, open }) {
  const [params, setParams] = useSearchParams();
  const wanted = params.get(HISTORY_PARAM);
  const view = params.get(HISTORY_VIEW_PARAM) === 'changes' ? 'changes' : 'document';
  const seen = useRef({ wanted: undefined, selected: undefined });
  const openRef = useRef(open);
  openRef.current = open;

  const selected = selectedId ?? null;
  useEffect(() => {
    if (!ready) return;
    const prev = seen.current;
    seen.current = { wanted, selected };
    if (wanted === selected) return;
    if (wanted !== prev.wanted) {
      openRef.current?.(wanted);
      return;
    }
    if (selected !== prev.selected) setParams((p) => write(p, selected), { replace: true });
  }, [ready, wanted, selected, setParams]);

  const select = useCallback((id) => setParams((p) => write(p, id)), [setParams]);
  const clear = useCallback(() => setParams((p) => write(p, null), { replace: true }), [setParams]);
  // The view of the entry on screen, named with it. `p` is the address as of
  // this render, and the address of a pick just made can still be on its way
  // (the router commits it in a transition): without the entry, a click on
  // Changes then dropped the pick or put back the entry before it.
  const setView = useCallback(
    (next) =>
      setParams((p) => {
        const out = write(p, selected);
        if (next === 'changes') out.set(HISTORY_VIEW_PARAM, 'changes');
        return out;
      }),
    [setParams, selected],
  );
  return { wanted, view, select, clear, setView };
}

/**
 * The address of the page at `path` with History entry `entryId` open on what
 * it changed: where a link to what an operation did goes (a job's page to its
 * entry in each document).
 */
export const historyChangesHref = (path, entryId) =>
  `${path}?${new URLSearchParams({ [HISTORY_PARAM]: entryId, [HISTORY_VIEW_PARAM]: 'changes' })}`;

/**
 * The query string `search` (a location's) with the History entry open shown
 * as the document as of it, not what it changed: where a link to that view
 * goes.
 */
export const documentViewSearch = (search) => {
  const next = new URLSearchParams(search);
  next.delete(HISTORY_VIEW_PARAM);
  const q = next.toString();
  return q ? `?${q}` : '';
};
