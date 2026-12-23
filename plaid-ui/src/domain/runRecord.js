// The one service request in flight on a document, remembered so a reloaded
// page can find it again.
//
// A request outlives the browser that made it: the service goes on, its
// progress keeps being recorded, and the result waits on the server for fifteen
// minutes (see the manual, "Presence and persistence"). What was missing was
// the id, so a fresh page had no way to ask. The client lets us MINT the id
// before submitting, which is what makes it safe to write down first and submit
// second — the alternative, learning the id from the server's `accepted` event,
// loses exactly the window a reload is most likely to fall in.
//
// Per user, per browser, because that is who reloaded the tab: a record names
// whose it is, and is nobody else's who signs in here after them. It is a
// pointer, not data: losing it costs the progress display, never the work.

import { appPrefix } from '../lib/uiConfig.js';

const key = (documentId) => `${appPrefix()}_run_${documentId}`;
const signedIn = () => localStorage.getItem('userId');

// A page that is going away must NOT delete the pointer to a run that is still
// going: the next page finding it is the entire point.
//
// This is not hypothetical. Tearing the page down kills the request's stream,
// and the client settles the promise when that happens ("Service closed the
// connection without a result") — indistinguishable, from the caller's side,
// from the run itself ending. The run's `finally` then cleared the record on
// its way out, so the reloaded page found nothing and the run vanished from
// the UI while the service carried on writing. This flag is what tells "the
// run ended" apart from "this page ended".
let unloading = false;
if (typeof window !== 'undefined') {
  // `pagehide` and not `beforeunload`: a page asks before it goes while a run
  // holds a document (useSavingGuard), and one whose person answered Stay is
  // not going away. Had `beforeunload` set the flag, the run that page went
  // on to finish would have left its record behind, and opening the document
  // again would have announced the run a second time, saying its later steps
  // had not run. `pagehide` comes before the page's streams are torn down.
  window.addEventListener('pagehide', () => {
    unloading = true;
  });
  // `pagehide` also fires when a page goes into the back/forward cache, and
  // such a page comes back alive. Without this the flag would stay set for the
  // rest of its life and no record would ever be cleared again.
  window.addEventListener('pageshow', () => {
    unloading = false;
  });
}

// Test seam: the flag is set by real navigation, and nothing resets it, since
// a page that has begun unloading never comes back.
export function __resetUnloadingForTests() {
  unloading = false;
}

// ---- Who says how a run ended ---------------------------------------------
//
// A run's result is said once, on whatever page of the app its tab shows as it
// ends (Luke, 2026-12-23). The document's own page says it while it is open
// (useServiceRun, useResumedRun), and the app's shell anywhere else
// (useAwayRuns). The record is what says it is still to be said: whoever says
// it takes the record first (`claimRun`). A run that ended while no page of
// the tab was there to see it is not announced later.

// The requests this load of the page has made or rejoined: the promise of the
// answer (null once contact was lost), and whether the page knows the request
// to have been running (`live`). One rejoined is not known to be until it
// reports, or answers as one still going (lib/attachRun.js).
const requests = new Map();

/** A request made here, or with `live` false, being rejoined. */
export function seeRun(requestId, live = true) {
  if (requests.has(requestId)) return requests.get(requestId);
  const entry = { live };
  entry.answer = new Promise((resolve, reject) => {
    entry.resolve = resolve;
    entry.reject = (error) => {
      if (error?.pending) entry.answer = null;
      reject(error);
    };
  });
  entry.answer.catch(() => {}); // whoever wants it asks for it
  requests.set(requestId, entry);
  return entry;
}
/** The promise of the answer of a request known to have been running here. */
export const runAnswer = (requestId) => {
  const entry = requests.get(requestId);
  return entry?.live ? entry.answer : null;
};
export const forgetRun = (requestId) => requests.delete(requestId);

// The documents open in this tab, and who wants to know that a run may be the
// shell's to follow: a document was left, or a run went on to another request.
const openDocuments = new Map(); // document id -> pages open on it
const listeners = new Set();
const tellListeners = () => {
  for (const listener of [...listeners]) listener();
};
export function onRunsChanged(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * A document's page opened. Returns its closing, which counts a tick later:
 * StrictMode closes and opens a page at once, and the write lock's own leave
 * (useWriteLock), which settles the record, waits the same tick.
 */
export function documentOpened(documentId) {
  openDocuments.set(documentId, (openDocuments.get(documentId) ?? 0) + 1);
  return () =>
    setTimeout(() => {
      const left = openDocuments.get(documentId) - 1;
      if (left) openDocuments.set(documentId, left);
      else {
        openDocuments.delete(documentId);
        tellListeners();
      }
    }, 0);
}
export const isDocumentOpen = (documentId) => openDocuments.has(documentId);

// The documents whose runs this TAB follows, which a reload keeps: the record
// is every tab's, and the result is said in the tab the person ran it in.
const followed = (documentId) => `${appPrefix()}_follows_${documentId}`;
export function followInTab(documentId) {
  try {
    sessionStorage.setItem(followed(documentId), '1');
  } catch {
    /* a blocked store only costs the message after a reload */
  }
}
const leaveToOthers = (documentId) => {
  try {
    sessionStorage.removeItem(followed(documentId));
  } catch {
    /* nothing to undo */
  }
};
export function documentsFollowed() {
  try {
    const prefix = followed('');
    return Object.keys(sessionStorage)
      .filter((name) => name.startsWith(prefix))
      .map((name) => name.slice(prefix.length));
  } catch {
    return [];
  }
}

/**
 * Take the saying of how the run ended. False when another page has said it,
 * or this page is going away. A run that has gone on to another request keeps
 * its record, which names that one.
 */
export function claimRun(documentId, requestId) {
  if (unloading) return false;
  const record = readRunRecord(documentId);
  if (!record) return false;
  if (record.requestId === requestId) clearRunRecord(documentId);
  else forgetRun(requestId);
  return true;
}

// `stepsAfter` names the steps after this one of a run the browser was
// ordering (Auto-analyze): rejoining reaches the step that was in flight and
// NOT the steps after it, which the resume names as not run.
// `step` names that step, for the resume to say it failed by its name.
// A record with no `requestId` has nothing to rejoin: Auto-analyze left during
// a built-in step or between steps, whose `stepsAfter` did not run.
// `task` is the run's task (TASKS), by which a rejoined run finds the app's
// words for its result's counts (useResumedRun).
// `part` names what this request of a run of several is about (a channel's
// speaker), for its message to begin with.
// `startedAt` is when the run began, now unless given: a later step of a run
// the browser is ordering gives the run's.
export function writeRunRecord(
  documentId,
  {
    requestId,
    projectId,
    label,
    task = null,
    step = null,
    stepsAfter = [],
    part = null,
    startedAt = Date.now(),
  },
) {
  if (!documentId) return;
  try {
    localStorage.setItem(
      key(documentId),
      JSON.stringify({
        requestId: requestId ?? null,
        projectId,
        label,
        task,
        step,
        stepsAfter,
        part,
        startedAt,
        user: signedIn(),
      }),
    );
  } catch {
    /* a blocked store only costs the resume */
  }
  followInTab(documentId);
  tellListeners();
}

// The page that orders a run's steps (Auto-analyze) holds a Web Lock for as
// long as it does, so another tab that finds its record knows the steps after
// the one in flight are still to come. The browser lets the lock go when the
// page closes. Where there are no Web Locks no page is ever seen to be open,
// and a record reads as one left behind.
export function holdRunPage(documentId) {
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  globalThis.navigator?.locks
    ?.request(key(documentId), { mode: 'shared' }, () => held)
    .catch(() => {});
  return release;
}

export async function runPageOpen(documentId) {
  try {
    const { held } = await globalThis.navigator.locks.query();
    return held.some((lock) => lock.name === key(documentId));
  } catch {
    return false;
  }
}

export function readRunRecord(documentId) {
  if (!documentId) return null;
  try {
    const raw = localStorage.getItem(key(documentId));
    if (!raw) return null;
    const rec = JSON.parse(raw);
    if (!rec?.projectId || (rec.user ?? null) !== signedIn()) return null;
    return rec;
  } catch {
    return null;
  }
}

export function clearRunRecord(documentId) {
  if (!documentId || unloading) return;
  forgetRun(readRunRecord(documentId)?.requestId);
  leaveToOthers(documentId);
  try {
    localStorage.removeItem(key(documentId));
  } catch {
    /* nothing to undo */
  }
}
