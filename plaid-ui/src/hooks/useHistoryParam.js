import { useCallback, useEffect, useRef } from 'react';
import { useAddressParams } from './useAddressParams.js';
import { useStickyState } from './useStickyState.js';
import { appPrefix } from '../lib/uiConfig.js';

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
//
// The view last chosen with the switch over an entry (`setView`) is remembered
// in this browser, for documents and vocabularies alike, and a pick opens on
// it: the state after the entry until something was chosen. It decides a pick
// and nothing else. The address says all of how an entry is shown, and one
// that names no view is always the state after it, so a reload or a link shows
// what was on screen whatever either browser remembers. A link that names a
// view is followed and not remembered.
const HISTORY_PARAM = 'history';
const HISTORY_VIEW_PARAM = 'historyView';
const VIEWS = ['changes', 'document'];

const write = (prev, id, view = null) => {
  const next = new URLSearchParams(prev);
  if (id) next.set(HISTORY_PARAM, id);
  else next.delete(HISTORY_PARAM);
  if (id && view === 'changes') next.set(HISTORY_VIEW_PARAM, 'changes');
  else next.delete(HISTORY_VIEW_PARAM);
  return next;
};

export function useHistoryParam({ selectedId, ready, open }) {
  const [params, setParams, addressNow] = useAddressParams();
  // The entry the address names now, and not the one last drawn: the router
  // draws an address some moments after it is set, and a pick followed at once
  // by Back never draws the entry's. Read as drawn, the pick looked like a
  // selection that moved on its own, and Back like no move at all, so the page
  // stayed on the entry, or its address came back.
  const wanted = addressNow().get(HISTORY_PARAM);
  const view = params.get(HISTORY_VIEW_PARAM) === 'changes' ? 'changes' : 'document';
  const [chosen, setChosen] = useStickyState(`${appPrefix()}_history_view`, null, (v) =>
    VIEWS.includes(v),
  );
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
    if (selected !== prev.selected) setParams((p) => write(p, selected, chosen), { replace: true });
  }, [ready, wanted, selected, chosen, setParams]);

  const select = useCallback((id) => setParams((p) => write(p, id, chosen)), [setParams, chosen]);
  const clear = useCallback(() => setParams((p) => write(p, null), { replace: true }), [setParams]);
  // The view of the entry on screen as the reader chose it, named with it,
  // since the address may name the entry before, or none, while a pick is on
  // its way.
  const setView = useCallback(
    (next) => {
      setChosen(next);
      setParams((p) => write(p, selected, next));
    },
    [setParams, setChosen, selected],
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
