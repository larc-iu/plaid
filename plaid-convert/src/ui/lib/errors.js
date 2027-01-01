// Turning a raw client or HTTP error into something a person should read.
//
// Every app's error toast passes through here, so the scrubbing happens once:
// a client error's message carries the request URL and the bare ids it was
// given ("HTTP 400 … at http://host/api/v1/…"), and none of that belongs on
// screen.

// The client's reader of a layer rule's refusal. By its real path: this file
// is reached from plain node, and that module imports nothing of the page.
import { violationsOf } from '../../client/constraints.js';
import { formatMessage, isMessage, message, messageOf, msg } from '../../messages.js';
import { byteSize } from './byteSize.js';

// A write refused because the document moved on since it was read. A
// message: the place that shows it makes it one.
export const CHANGED_ELSEWHERE = msg(
  'Changed elsewhere. Now showing the latest version. Redo your edit.',
);

// Pull an HTTP status off an error object or its message ("HTTP 423 …").
export const statusOf = (error) => {
  if (error && typeof error.status === 'number') return error.status;
  const m = String((error && error.message) || error || '').match(/\bHTTP (\d{3})\b/);
  return m ? Number(m[1]) : null;
};

// What the server answers a read of a project the reader cannot open: 400 for
// an id that is no id at all, and for one that is not there (a deleted project
// too) 404 to an admin and 403 to anyone else, who must not learn from the
// status whether it exists. Asking again gets the same answer.
const PROJECT_NOT_FOUND = new Set([400, 403, 404]);
export const projectNotFound = (error) => !!error && PROJECT_NOT_FOUND.has(statusOf(error));

export const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

// True for the "you cannot see or do this" class, so a screen a low-privilege
// user legitimately opens can stay quiet about the reads it is refused.
export const isPermissionError = (error) => {
  const s = statusOf(error);
  if (s === 401 || s === 403) return true;
  const text = String((error && error.message) || error || '');
  return /no accessible projects|lacks sufficient privileges|not authoriz/i.test(text);
};

const UNREACHABLE = msg('Failed to reach the server. Check your connection and try again.');

// A write the server refused because another change held the database for
// longer than the client waits (503 with `code: "database-busy"`). The server
// was reached, so it is not UNREACHABLE. Known by the code, never the words.
export const isDatabaseBusy = (error) =>
  statusOf(error) === 503 && error?.responseData?.code === 'database-busy';
const DATABASE_BUSY = msg('The server is busy with another change. Try again shortly.');

// A failure that is the network's and passes once it is back. The write queue
// (domain/WriteQueue.js) waits out exactly these, so what a toast calls "Could
// not reach the server" is what the queue keeps retrying. This file imports
// nothing of the page, which is what lets the queue share it.
export const isUnreachable = (error) => {
  const s = statusOf(error);
  if (s === 0 || s === 502 || s === 503 || s === 504) return true;
  // Any other answer below 500 came from a server that was reached.
  if (s !== null && s < 500) return false;
  const text = String((error && error.message) || error || '');
  // fetch's TypeError, an aborted or timed-out request, or the dev proxy's
  // bodyless 500.
  return /Failed to fetch|NetworkError|timed out|Unable to read error response/i.test(text);
};

// A write whose answer never came back: the connection dropped, the answer
// was garbled, or the server took longer than the client waits (a gateway
// timeout included). The server may have made the change, so it is not the
// network's "could not reach" but its own case. The client puts the request's
// `method` on the error, and a read changes nothing either way.
//
// A 502 is one of them. A gateway answers it both when the server was down
// and when the server stored the write and then dropped the connection, and
// nothing in the answer tells the two apart.
//
// A few reads go as a POST (a query, a token count, token profiles, a layer rule check, the
// values a rule would refuse, signing in, looking an invite up), and saved
// nothing either way. plaid-client-js's and plaid-client-py's services keep the
// same list (readPosts.test.js and test_read_posts.py hold the three equal).
const READ_POSTS =
  /\/api\/v1\/(?:query|query\/(?:token|annotation)-counts|login|invites\/lookup|(?:token|span|relation)-layers\/[^/?#]+\/constraints\/(?:check|refused-values)|token-layers\/[^/?#]+\/profiles)(?:[?#]|$)/;

export const isUnknownOutcome = (error) => {
  const method = String((error && error.method) || '').toUpperCase();
  if (!method || method === 'GET' || method === 'HEAD') return false;
  const url = String(error.url || String(error.message || '').match(/\bat (\S+)$/)?.[1] || '');
  if (READ_POSTS.test(url)) return false;
  const s = statusOf(error);
  return s === 0 || s === 502 || s === 504 || (s === null && isUnreachable(error));
};

// A write refused because what it names is gone: another user deleted the
// word, the annotation or the entry since this screen read it. The server
// answers a writer 403 for an id it cannot place in a project (the core's
// unknown-id ruling) with `unresolved: true` in its body. An admin, and a
// route that looks the id up itself, answers 404. A body without it is a
// real refusal, though its wording may be the same ("the project this entity
// belongs to" is also said to a writer who just lost access). The message
// test is for an error that lost its body.
const GONE_403 =
  /\bthe project this entity belongs to\b|\baccess to vocab layer(?:\(s\))?\s*(?:\[\s*\])?$/i;

export const isGone = (error) => {
  const method = String((error && error.method) || '').toUpperCase();
  if (!method || method === 'GET' || method === 'HEAD') return false;
  const s = statusOf(error);
  if (s === 404) return true;
  if (s !== 403) return false;
  if (error?.responseData?.unresolved === true) return true;
  if (String(error?.responseData?.error ?? '').trim()) return false;
  const text = String(error?.message || '').replace(/\s+at\s+https?:\/\/\S+$/i, '');
  return GONE_403.test(text.trim());
};

// A create refused because the id it names was used before (409 with
// `error: "id-taken"`): the page minted the id, so the create it sent earlier
// landed and its answer was lost. What was made is there under that id,
// unless `deleted` says it was deleted since.
export const isIdTaken = (error) =>
  statusOf(error) === 409 &&
  (error?.responseData?.error === 'id-taken' || error?.responseData?.['id-taken'] === true);

// A file, a recording or the copy of a document with a recording refused
// because the project's files would take more than they may together (413
// with `project-full`). Not a file too large by itself, which is a 413 too.
export const isProjectFull = (error) =>
  statusOf(error) === 413 && error?.responseData?.['project-full'] === true;

// A write refused because its Idempotency-Key was sent before with another
// request (422 with `error: "idempotency-key-reused"`).
export const isKeyReused = (error) =>
  statusOf(error) === 422 && error?.responseData?.error === 'idempotency-key-reused';

// A text save refused because the text, or the document, changed since the
// save was planned (409 `text-changed`, or the document's version): it is
// planned again on what is stored now. A taken id is not that.
export const isTextChanged = (error) => statusOf(error) === 409 && !isIdTaken(error);

// A write refused by a rule its layer declares (422 with `violations`): two
// heads on one word, a value outside a closed tagset, a relation across
// sentences. Nothing was stored. Not a conflict: the same write refused again
// the same way, so the screen puts the value back rather than refetch. The
// violations themselves are the client's `violationsOf`.
export const isConstraintViolation = (error) => violationsOf(error) !== null;

// A write refused because the document changed under it: a conflict (409),
// or what it names is gone. Either way the screen refetches and shows what
// is there now. A taken id is not that: it is the page's own create.
export const isChangedElsewhere = (error) =>
  (statusOf(error) === 409 && !isIdTaken(error)) || isGone(error);

// A message: the place that shows it makes it one.
export const UNKNOWN_OUTCOME_TITLE = msg('Not confirmed');
const GONE = msg('Changed or removed by someone else.');
const UNKNOWN_OUTCOME = msg(
  'The server did not answer in time. This change may or may not have been saved.',
);

// The sentence humanizeError words an unknown outcome with, read back: most
// callers hand notifyError that string, not the error. `show` is how it was
// shown, in English unless the caller says.
export const saysUnknownOutcome = (text, show = formatMessage) =>
  typeof text === 'string' && text.includes(show(message(UNKNOWN_OUTCOME)));

// A message that names a record by its id was written for a developer. A
// sentence with the id swapped for a stand-in word reads broken ("Vocab item
// this item not found"), so such a message is replaced whole: a missing
// record is "Not found.", anything else is the caller's fallback (itself
// passed over when it too names an id). The toast's title already names the
// action that failed.
const namesAnId = (text) => text.search(UUID_RE) !== -1;

const errorText = (error) => String((error && error.message) || error || '');

// plaid-client's DocumentLockLost, whose message names the document by id. A
// document model folds it into a string ("Failed to …: The lock on document
// … lapsed"), so the message is read as well as the name.
const isLockLost = (error) =>
  (error && error.name === 'DocumentLockLost') ||
  /\block on document \S+ lapsed\b/i.test(String((error && error.message) || error || ''));

// A query or a count core stopped at its time limit: 422 with `code:
// "query-timeout"`. Never 408, which a browser sends again by itself on a
// kept-alive connection, so the query ran twice and the page waited out its
// own timeout (SCL7-7). The clients wait past the limit, so the answer
// reaches the page and is not taken for a lost connection.
export const isQueryTimeout = (error) =>
  statusOf(error) === 422 && error?.responseData?.code === 'query-timeout';

// A query its queue of large queries had no room for before its time limit
// (503).
const QUERY = /\/api\/v1\/query(?:[?#]|$)/;
const urlOf = (error) =>
  String(error?.url || String(error?.message || '').match(/\bat (\S+)$/)?.[1] || '');
const TOO_LONG = msg('The search took too long. Narrow it and try again.');
const BUSY = msg('The server is busy. Try again in a moment.');

// The server's own sentence on a refusal (403), where it is one a reader can
// act on: it names no id. Null otherwise.
export const refusalSaid = (error) => {
  if (statusOf(error) !== 403) return null;
  const said = String(error?.responseData?.error ?? '').trim();
  return said && !namesAnId(said) ? said : null;
};

// Who holds the lock a 423 names, when the answer says: core's lock route
// answers `{error, user-id}`, a write refused under a lock "... is locked by
// <user>". Null when it names no one.
const lockHolder = (error) => {
  const body = error?.responseData;
  const named = body?.['user-id'] ?? body?.['locked-by'];
  if (typeof named === 'string' && named.trim()) return named.trim();
  const said = String(body?.error ?? errorText(error));
  const m = said.match(/\bis locked by (\S+?)\.?$/);
  return m ? m[1] : null;
};

// The client's own words for an error are messages (`{message, values}`,
// messages.js), and so is what an error the package threw says. A sentence
// the server wrote is text, shown as it came. `fallback` is a message or
// text. `me` is the id of the person who reads it, so a lock they hold is
// worded as their own other tab (plaid-ui's humanizeError passes the
// signed-in account), and null words every lock as someone else's.
export const humanizeError = (
  error,
  fallback = message('Something went wrong.'),
  { me = null } = {},
) => {
  // A message already is what a person reads.
  if (isMessage(error)) return error;
  // A service request the server took and has forgotten (plaid-client's
  // `requestService`): it restarted meanwhile, or the run ended long ago.
  if (error?.requestGone === true) {
    return message('The server no longer has this request. How it ended is not known.');
  }
  if (isUnknownOutcome(error)) return message(UNKNOWN_OUTCOME);
  if (isQueryTimeout(error)) return message(TOO_LONG);
  if (statusOf(error) === 503 && QUERY.test(urlOf(error))) return message(BUSY);
  if (isDatabaseBusy(error)) return message(DATABASE_BUSY);
  if (isUnreachable(error)) return message(UNREACHABLE);
  if (isGone(error)) return message(GONE);
  if (isLockLost(error)) return message('The lock on this document lapsed.');
  if (isIdTaken(error)) {
    return error.responseData?.deleted
      ? message('This was deleted.')
      : message('This was saved already.');
  }
  if (isProjectFull(error)) {
    return message("Over the project's file limit ({used} of {max} used).", {
      used: byteSize(error.responseData['project-used-bytes']),
      max: byteSize(error.responseData['project-max-bytes']),
    });
  }
  if (isKeyReused(error)) return message('This change was not sent: try it again.');
  // An upload over a recording someone else added since this page read the
  // document. Not "Redo your edit": redoing it would mean deleting theirs.
  if (statusOf(error) === 409 && error?.responseData?.['media-exists'] === true) {
    return message('Another recording was added elsewhere. Now showing it.');
  }
  // A vocabulary or project delete refused while other projects use the
  // vocabulary: core counts them and says so. Nothing changed elsewhere.
  if (statusOf(error) === 409 && Number.isInteger(error?.responseData?.['other-projects'])) {
    const said = String(error.responseData.error ?? '').trim();
    if (said && !namesAnId(said)) return said;
  }
  // The server words the first violation by layer name, never by app.
  if (isConstraintViolation(error)) {
    const said = String(error.responseData.error ?? '').trim();
    return said && !namesAnId(said) ? said : message('Not allowed by the rules of this layer.');
  }
  // An edit that names a row whose create was refused, held back unsent by
  // the document model (DocumentModel.js `dependencyError`).
  if (statusOf(error) === 400 && /\bdepends on was not saved\b/i.test(errorText(error))) {
    return message('Depends on an edit that was not saved.');
  }
  // A link picked on a page opened before the vocabulary was unlinked.
  if (statusOf(error) === 400 && /\bnot linked to the vocab layer\b/.test(errorText(error))) {
    return message('This vocabulary is no longer linked to the project.');
  }
  // A request the server could not read (a malformed id, a missing field): a
  // fault of the page, which nothing on screen can explain.
  if (statusOf(error) === 400 && /\bRequest validation failed\b/i.test(errorText(error))) {
    return namesAnId(String(formatMessage(fallback))) ? message('Something went wrong.') : fallback;
  }
  // A save refused because two rows of a layer that forbids overlap would
  // share text. Nothing changed elsewhere, so "Redo your edit" is wrong.
  if (statusOf(error) === 409) {
    const said = String(error?.responseData?.error ?? errorText(error)).trim();
    if (/\bwhich the layer does not allow\b/.test(said) && !namesAnId(said)) return said;
    if (
      /\bwhich the layer does not allow\b|\boverlaps? with existing token|\bwould overlap with existing token|\bwould create overlap\b/i.test(
        said,
      )
    ) {
      return message('Overlaps another row on this layer. Nothing was saved.');
    }
  }
  switch (statusOf(error)) {
    case 401:
      return message('Your sign-in is no longer valid.');
    case 403:
      return message("You don't have permission to do that.");
    case 404:
      return message('Not found.');
    case 409:
      // Both apps resync a document after a conflict, so the user is never
      // told to reload by hand.
      return message(CHANGED_ELSEWHERE);
    case 413:
      if (/\/media(?:[?#]|$)/.test(urlOf(error))) {
        return message('The recording is over the size limit.');
      }
      // Over the server's cap on a request's body, or on the rows one import
      // takes. A document that long is to be split (the huge-documents
      // ruling), not sent in pieces.
      return /\/api\/v1\/imports\b/.test(urlOf(error))
        ? message('Too large to import. Split the longest documents into shorter ones.')
        : message('This document is too large to save. Split it into shorter documents.');
    case 423: {
      const holder = lockHolder(error);
      if (holder && holder === me) {
        return message(
          'This document is being edited in another tab of yours. Try again in a moment.',
        );
      }
      return holder
        ? message('This document is being edited right now by {name}. Try again in a moment.', {
            name: holder,
          })
        : message(
            'This document is being edited right now (by another user or a service). Try again in a moment.',
          );
    }
    case 500:
      return message('The server hit an unexpected error. Try again in a moment.');
    default:
      break;
  }
  const said = String((error && error.message) || error || '')
    .replace(/\s*at\s+https?:\/\/\S+/gi, '') // " at http://…/api/v1/…"
    .replace(/^HTTP \d+\s*/i, '')
    .trim();
  const fallbackSaid = namesAnId(String(formatMessage(fallback)))
    ? message('Something went wrong.')
    : fallback;
  if (namesAnId(said)) return /\bnot found\b/i.test(said) ? message('Not found.') : fallbackSaid;
  // An error the package threw for a person to read says its own message.
  if (said && error?.messageId !== undefined) return messageOf(error);
  return said || fallbackSaid;
};

// A sign-in that fails says one thing to the person typing, so the general
// wording for 401 ("your sign-in is no longer valid") does not belong on that screen.
// The server says an account is deactivated only to someone who typed its right
// password (a 403 with `deactivated`). Everything else reads as it does
// everywhere: a server that is down, a 500.
export const signInError = (error) => {
  if (statusOf(error) === 401) return message('Email or password is incorrect.');
  if (statusOf(error) === 403 && error?.responseData?.deactivated === true) {
    return message('This account is deactivated.');
  }
  return humanizeError(error, message('Failed to sign in.'));
};
