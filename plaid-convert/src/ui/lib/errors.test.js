import { describe, it, expect } from 'vitest';
import { formatMessage } from '../../messages.js';
import {
  humanizeError as humanized,
  refusalSaid,
  isChangedElsewhere,
  isGone,
  isKeyReused,
  isPermissionError,
  isQueryTimeout,
  isTextChanged,
  isUnreachable,
  isUnknownOutcome,
  signInError as signInSaid,
  statusOf,
} from './errors.js';

// Their words are messages (../../messages.js): read here in English.
const humanizeError = (...args) => formatMessage(humanized(...args));
const signInError = (error) => formatMessage(signInSaid(error));

// The one place a status becomes a sentence. What it has to hold: a client
// error's raw message carries the request URL and the ids it was given, and
// screens all over both apps used to hand that message to a toast or a banner
// untouched. Passing the ERROR rather than its message is what lets the status
// be read rather than parsed back out of the text.

const httpError = (status, said = 'Nope') => {
  const e = new Error(`HTTP ${status} ${said} at http://localhost:8085/api/v1/projects/abc`);
  e.status = status;
  return e;
};

describe('reading a status', () => {
  it('takes it off the error', () => {
    expect(statusOf(httpError(423))).toBe(423);
  });

  it('parses it back out of a message when that is all there is', () => {
    expect(statusOf('HTTP 409 conflict at http://x/y')).toBe(409);
  });

  it('answers null when there is none', () => {
    expect(statusOf(new Error('the disk is on fire'))).toBe(null);
    expect(statusOf(null)).toBe(null);
  });
});

describe('what a person is told', () => {
  it('tells a create whose row is there from one whose row was deleted since', () => {
    const taken = (deleted) =>
      Object.assign(httpError(409, 'id-taken'), {
        responseData: { error: 'id-taken', 'id-taken': true, id: 'x', deleted },
      });
    expect(humanizeError(taken(false))).toBe('This was saved already.');
    expect(humanizeError(taken(true))).toBe('This was deleted.');
  });

  // H36: an upload over a recording someone else added since. "Redo your
  // edit" would mean deleting theirs.
  it('says another recording was added, not to redo the upload', () => {
    const exists = Object.assign(httpError(409, 'Media file already exists'), {
      responseData: { error: 'Media file already exists', 'media-exists': true, 'media-url': '/m' },
    });
    expect(humanizeError(exists)).toBe('Another recording was added elsewhere. Now showing it.');
    expect(isChangedElsewhere(exists)).toBe(true);
    expect(humanizeError(httpError(409, 'conflict'))).toMatch(/Redo your edit/);
  });

  // A delete refused while other projects use a vocabulary: core counts them
  // (`other-projects`) and says so. Nothing changed elsewhere.
  it('says how many other projects stand in the way of a delete', () => {
    const refused = (said, n) =>
      Object.assign(httpError(409, said), { responseData: { error: said, 'other-projects': n } });
    expect(humanizeError(refused('1 other project uses a vocabulary of this project.', 1))).toBe(
      '1 other project uses a vocabulary of this project.',
    );
    expect(humanizeError(refused('3 other projects use this vocabulary.', 3))).toBe(
      '3 other projects use this vocabulary.',
    );
  });

  // An overlap refusal changed nothing elsewhere, so it is not "Redo your edit".
  it('says what an overlap refusal is, not that something changed elsewhere', () => {
    const said =
      'The change would leave two tokens of layer "Rows" over the same text, which the layer does not allow.';
    const textSave = Object.assign(httpError(409, said), { responseData: { error: said } });
    expect(humanizeError(textSave)).toBe(said);
    for (const message of [
      'Token overlaps with existing token(s) in non-overlapping layer',
      'Updated token would overlap with existing token(s)',
      'Bulk-created token overlaps with existing token(s)',
      'Merged token would overlap with existing token(s)',
      'Shifted boundary would create overlap',
    ]) {
      const refused = Object.assign(httpError(409, message), { responseData: { error: message } });
      expect(humanizeError(refused)).toBe('Overlaps another row on this layer. Nothing was saved.');
    }
    const byId =
      'The change would leave two tokens of layer "01a04095-38c4-74d1-8450-a7d6a0267af7" over the same text, which the layer does not allow.';
    expect(
      humanizeError(Object.assign(httpError(409, byId), { responseData: { error: byId } })),
    ).toBe('Overlaps another row on this layer. Nothing was saved.');
  });

  it('names who holds the lock when the answer says', () => {
    const lockRoute = Object.assign(httpError(423, 'Document is locked'), {
      responseData: { error: 'Document is locked', 'user-id': 'b@x.com' },
    });
    expect(humanizeError(lockRoute)).toBe(
      'This document is being edited right now by b@x.com. Try again in a moment.',
    );
    const said = 'Document 01a04095-38c4-74d1-8450-a7d6a0267af7 is locked by c@x.com';
    const write = Object.assign(httpError(423, said), { responseData: { error: said } });
    expect(humanizeError(write)).toBe(
      'This document is being edited right now by c@x.com. Try again in a moment.',
    );
    expect(humanizeError(httpError(423))).toMatch(/by another user or a service/);
  });

  it('says a lock the reader holds is their own other tab, never their own id', () => {
    const me = { me: 'a@b.com' };
    const own = Object.assign(httpError(423, 'Document is locked'), {
      responseData: { error: 'Document is locked', 'user-id': 'a@b.com' },
    });
    expect(humanizeError(own, undefined, me)).toBe(
      'This document is being edited in another tab of yours. Try again in a moment.',
    );
    const said = 'Document 01a04095-38c4-74d1-8450-a7d6a0267af7 is locked by a@b.com';
    const write = Object.assign(httpError(423, said), { responseData: { error: said } });
    expect(humanizeError(write, undefined, me)).not.toMatch(/a@b\.com/);
    const theirs = Object.assign(httpError(423, 'Document is locked'), {
      responseData: { error: 'Document is locked', 'user-id': 'b@x.com' },
    });
    expect(humanizeError(theirs, undefined, me)).toMatch(/by b@x\.com/);
    // Nobody named: every lock is someone else's.
    expect(humanizeError(own)).toMatch(/by a@b\.com/);
  });

  it('says the same sentence for a status whether or not the object carries it', () => {
    const withObject = humanizeError(httpError(403));
    const withMessage = humanizeError(httpError(403).message);
    expect(withObject).toBe(withMessage);
    expect(withObject).toBe("You don't have permission to do that.");
  });

  it('never shows the request URL or a bare id', () => {
    const said = humanizeError(
      new Error('Bad request 11111111-2222-3333-4444-555555555555 at http://localhost:8085/api/v1'),
    );
    expect(said).not.toMatch(/http/);
    expect(said).not.toMatch(/1111/);
  });

  it('says a record named by its id is not found, without swapping a stand-in word for the id', () => {
    expect(
      humanizeError(new Error('Vocab item 01a04095-38c4-74d1-8450-a7d6a0267af7 not found')),
    ).toBe('Not found.');
    expect(humanizeError('Morpheme 01a04095-38c4-74d1-8450-a7d6a0267af7 not found')).toBe(
      'Not found.',
    );
  });

  it('shows the fallback for any other message that names a record by its id', () => {
    expect(
      humanizeError(
        new Error('HTTP 400 Token 01a04095-38c4-74d1-8450-a7d6a0267af7 is out of bounds'),
        'Could not save.',
      ),
    ).toBe('Could not save.');
  });

  it('words a lapsed document lock without the document id', () => {
    const lost = new Error(
      'The lock on document 01a04095-38c4-74d1-8450-a7d6a0267af7 lapsed: it could not be renewed.',
    );
    lost.name = 'DocumentLockLost';
    expect(humanizeError(lost)).toBe('The lock on this document lapsed.');
    // What a document model's error channel carries: the label and the message, as one string.
    expect(humanizeError(`Failed to split morpheme: ${lost.message}`)).toBe(
      'The lock on this document lapsed.',
    );
  });

  it('passes over a fallback that itself names an id', () => {
    const raw =
      'Failed to split morpheme: Token 01a04095-38c4-74d1-8450-a7d6a0267af7 out of bounds';
    expect(humanizeError(raw, raw)).toBe('Something went wrong.');
  });

  it('never says "item"', () => {
    for (const e of [
      httpError(404),
      new Error('Vocab item 01a04095-38c4-74d1-8450-a7d6a0267af7 not found'),
      new Error('bad thing 01a04095-38c4-74d1-8450-a7d6a0267af7'),
    ]) {
      expect(humanizeError(e)).not.toMatch(/\bitem\b/);
    }
  });

  it('names the network rather than the server when the server was never reached', () => {
    expect(humanizeError(new TypeError('Failed to fetch'))).toMatch(/Check your connection/);
    expect(humanizeError(httpError(503))).toMatch(/Check your connection/);
  });

  it('falls back only when there is nothing to say', () => {
    expect(humanizeError(null, 'Nothing loaded.')).toBe('Nothing loaded.');
    expect(humanizeError(new Error('  '), 'Nothing loaded.')).toBe('Nothing loaded.');
    expect(humanizeError(new Error('the disk is on fire'), 'Nothing loaded.')).toBe(
      'the disk is on fire',
    );
  });

  it('recognises the refusals a screen may stay quiet about', () => {
    expect(isPermissionError(httpError(403))).toBe(true);
    expect(isPermissionError(httpError(401))).toBe(true);
    expect(isPermissionError(httpError(404))).toBe(false);
  });
});

describe('a failed sign-in', () => {
  it('does not tell someone typing a password that their session expired', () => {
    expect(signInError(httpError(401, 'Invalid credentials'))).toBe(
      'Email or password is incorrect.',
    );
  });

  // PB-21: the right password on a deactivated account. A wrong one reads as
  // for any account, so only someone who has the password learns this.
  it('says the account is deactivated when the server says the password was right', () => {
    const e = httpError(403, 'This account is deactivated.');
    e.responseData = { error: 'This account is deactivated.', deactivated: true };
    expect(signInError(e)).toBe('This account is deactivated.');
  });

  it('says what else went wrong, in the usual words', () => {
    expect(signInError(new TypeError('Failed to fetch'))).toMatch(/Check your connection/);
    expect(signInError(httpError(500))).toMatch(/unexpected error/);
  });

  it('shows no URL whatever happened', () => {
    for (const status of [400, 401, 403, 500, 503]) {
      expect(signInError(httpError(status))).not.toMatch(/http/);
    }
  });
});

// A write whose answer never came back may have landed: the connection
// dropped, the answer was garbled, or the server took longer than the client
// waits. The client says which request it was (`method`).
describe('a write whose answer was lost', () => {
  const lost = (method, message = 'Network error: Failed to fetch at http://x/api/v1/spans') =>
    Object.assign(new Error(message), { status: 0, method });
  const MAYBE = 'The server did not answer in time. This change may or may not have been saved.';

  it('is told apart from a read that could not reach the server', () => {
    expect(isUnknownOutcome(lost('POST'))).toBe(true);
    expect(isUnknownOutcome(lost('PATCH', 'Request timed out at http://x/api/v1/spans'))).toBe(
      true,
    );
    expect(isUnknownOutcome(lost('DELETE', 'Network error: Unexpected token < at http://x'))).toBe(
      true,
    );
    expect(isUnknownOutcome(Object.assign(httpError(504), { method: 'PUT' }))).toBe(true);
    expect(isUnknownOutcome(lost('GET'))).toBe(false);
    expect(isUnknownOutcome(new TypeError('Failed to fetch'))).toBe(false);
    expect(isUnknownOutcome(Object.assign(httpError(500), { method: 'POST' }))).toBe(false);
    expect(isUnknownOutcome(Object.assign(httpError(503), { method: 'POST' }))).toBe(false);
  });

  // A gateway answers 502 both when the server was down and when it stored
  // the write and then dropped the connection (V5, H5-2 and H7-3).
  it('counts a 502 on a write as lost, and on a read as the network', () => {
    const bad = (method) =>
      Object.assign(httpError(502, 'Unable to read error response'), {
        method,
        url: 'http://x/api/v1/spans',
      });
    expect(isUnknownOutcome(bad('POST'))).toBe(true);
    expect(isUnknownOutcome(bad('PATCH'))).toBe(true);
    expect(humanizeError(bad('POST'))).toBe(MAYBE);
    expect(isUnknownOutcome(bad('GET'))).toBe(false);
    expect(humanizeError(bad('GET'))).toMatch(/Failed to reach the server/);
  });

  it('says it may or may not have been saved', () => {
    expect(humanizeError(lost('POST'))).toBe(MAYBE);
    expect(humanizeError(lost('get'))).toMatch(/Failed to reach the server/);
  });

  // An edit made on a row whose create was refused is held back unsent by the
  // document model, with this message.
  it('says an edit depended on one that was not saved', () => {
    const e = Object.assign(new Error('HTTP 400 The edit this one depends on was not saved.'), {
      status: 400,
    });
    expect(humanizeError(e)).toBe('Depends on an edit that was not saved.');
  });

  // H2-12-6: a link picked on a page opened before the vocabulary was
  // unlinked from the project.
  it('says a vocabulary is no longer linked to the project', () => {
    const e = Object.assign(
      new Error('HTTP 400 Cannot create vocab link: project is not linked to the vocab layer'),
      { status: 400 },
    );
    expect(humanizeError(e)).toBe('This vocabulary is no longer linked to the project.');
  });

  // Q1-IGT-POLISH-1: a comment on an unanalyzed word's morpheme sent its
  // derived id, and the 400 was read as a refused create the user never made.
  it('reads a request the server could not parse as the caller fallback, not a lost edit', () => {
    const e = Object.assign(
      new Error('HTTP 400 Request validation failed. entity-id: should be a uuid'),
      { status: 400, method: 'POST' },
    );
    expect(humanizeError(e)).toBe('Something went wrong.');
    expect(humanizeError(e, 'Failed to post the comment.')).toBe('Failed to post the comment.');
  });

  // A few reads are POSTs: a query, a token count, a layer rule check, the
  // values a rule would refuse, signing in, looking an invite up. Nothing can
  // have been saved by them.
  it('is not a read sent as a POST', () => {
    const at = (url, message = 'Network error: Failed to fetch') =>
      Object.assign(new Error(`${message} at ${url}`), { status: 0, method: 'POST', url });
    expect(isUnknownOutcome(at('http://x/api/v1/query'))).toBe(false);
    expect(isUnknownOutcome(at('http://x/api/v1/query?as-of=2026-01-01'))).toBe(false);
    expect(isUnknownOutcome(at('http://x/api/v1/login', 'Request timed out'))).toBe(false);
    expect(isUnknownOutcome(at('http://x/api/v1/invites/lookup'))).toBe(false);
    expect(signInError(at('http://x/api/v1/login'))).toMatch(/Failed to reach the server/);
    expect(isUnknownOutcome(at('http://x/api/v1/query/token-counts'))).toBe(false);
    expect(isUnknownOutcome(at('http://x/api/v1/token-layers/L1/profiles'))).toBe(false);
    for (const kind of ['token-layers', 'span-layers', 'relation-layers']) {
      expect(isUnknownOutcome(at(`http://x/api/v1/${kind}/L1/constraints/check`))).toBe(false);
    }
    expect(isUnknownOutcome(at('http://x/api/v1/span-layers/L1/constraints/refused-values'))).toBe(
      false,
    );
    expect(isUnknownOutcome(at('http://x/api/v1/span-layers/L1/constraints/repair'))).toBe(true);
    expect(isUnknownOutcome(at('http://x/api/v1/span-layers/L1/constraints/igt'))).toBe(true);
    expect(isUnknownOutcome(at('http://x/api/v1/invites/redeem'))).toBe(true);
    expect(isUnknownOutcome(at('http://x/api/v1/query-log'))).toBe(true);
  });
});

// A writer's write to something another user deleted is answered 403 with no
// project named (the core's unknown-id ruling), an admin's 404 (D3).
describe('a write to something that is gone', () => {
  const refused = (status, said, method = 'PATCH') =>
    Object.assign(httpError(status, said), {
      method,
      responseData: { error: said },
    });
  const GONE = 'Changed or removed by someone else.';

  it('is told apart from a refusal that names its project', () => {
    const gone = Object.assign(
      refused(
        403,
        'User b@x.com lacks sufficient privileges to write the project this entity belongs to',
      ),
      { responseData: { error: 'x', unresolved: true } },
    );
    expect(isGone(gone)).toBe(true);
    expect(isChangedElsewhere(gone)).toBe(true);
    expect(humanizeError(gone)).toBe(GONE);
    const real = refused(
      403,
      'User b@x.com lacks sufficient privileges to write project 0199aaaa-0000-7000-8000-000000000001',
    );
    expect(isGone(real)).toBe(false);
    expect(humanizeError(real)).toBe("You don't have permission to do that.");
  });

  it("reads the server's unresolved field before the wording (D23)", () => {
    const said = 'Any wording at all, naming vocab layer 0199aaaa-0000';
    const gone = Object.assign(httpError(403, said), {
      method: 'DELETE',
      responseData: { error: said, unresolved: true },
    });
    expect(isGone(gone)).toBe(true);
    expect(humanizeError(gone)).toBe(GONE);
    expect(isGone(refused(403, said, 'DELETE'))).toBe(false);
    expect(isGone({ ...gone, method: 'GET' })).toBe(false);
  });

  it('reads the message off the error when the body is not there', () => {
    const e = Object.assign(
      new Error(
        'HTTP 403 User b@x.com lacks sufficient privileges to write the project this entity belongs to at http://x/api/v1/spans/1',
      ),
      { status: 403, method: 'POST' },
    );
    expect(isGone(e)).toBe(true);
  });

  // H1 S5: the core words a refusal for an entity whose project the request
  // did not name the same way whether the entity is gone or the writer lost
  // access. Only `unresolved` says gone.
  it('is not a write by someone who just lost access', () => {
    const said =
      'User b@x.com lacks sufficient privileges to write the project this entity belongs to';
    const lostAccess = refused(403, said);
    expect(isGone(lostAccess)).toBe(false);
    expect(isChangedElsewhere(lostAccess)).toBe(false);
    expect(humanizeError(lostAccess)).toBe("You don't have permission to do that.");
    expect(isGone(refused(403, 'User b@x.com lacks read access to vocab layer ', 'POST'))).toBe(
      false,
    );
  });

  it('covers a vocabulary entry whose vocabulary cannot be placed', () => {
    const unplaced = Object.assign(
      refused(403, 'User b@x.com lacks read access to vocab layer ', 'POST'),
      {
        responseData: { error: 'User b@x.com lacks read access to vocab layer ', unresolved: true },
      },
    );
    expect(isGone(unplaced)).toBe(true);
    expect(
      isGone(refused(403, 'User b@x.com lacks read access to vocab layer 0199aaaa-0000', 'POST')),
    ).toBe(false);
  });

  it('counts a 404 on a write, and never a read', () => {
    expect(humanizeError(refused(404, 'Not found', 'DELETE'))).toBe(GONE);
    expect(isGone(refused(404, 'Not found', 'GET'))).toBe(false);
    expect(humanizeError(refused(404, 'Not found', 'GET'))).toBe('Not found.');
    expect(isGone(httpError(404))).toBe(false);
  });

  it('is a change elsewhere, as a 409 is', () => {
    expect(isChangedElsewhere(refused(409, 'conflict'))).toBe(true);
    expect(isChangedElsewhere(refused(400, 'bad'))).toBe(false);
  });
});

// R2-DEBT-APPS-7: one reader of each refusal, for every app's text save.
describe('the refusals a text save reads', () => {
  const err = (status, responseData = {}) =>
    Object.assign(new Error('x'), { status, responseData });
  it('tells a reused key and a changed text', () => {
    expect(isKeyReused(err(422, { error: 'idempotency-key-reused' }))).toBe(true);
    expect(isKeyReused(err(422, { violations: [] }))).toBe(false);
    expect(isTextChanged(err(409, { 'text-changed': true }))).toBe(true);
    expect(isTextChanged(err(409, { error: 'Document version mismatch' }))).toBe(true);
    expect(isTextChanged(err(409, { error: 'id-taken', id: 'a' }))).toBe(false);
    expect(isTextChanged(err(422, {}))).toBe(false);
  });
});

// A request over the server's JSON body cap (413) says what to do in words,
// not the server's byte count (the huge-documents ruling: split it).
describe('a request too large for the server', () => {
  it('says to split the document', () => {
    const err = Object.assign(
      new Error(
        'HTTP 413 Request body exceeds JSON cap of 10485760 bytes at http://x/api/v1/batch',
      ),
      { status: 413, method: 'POST' },
    );
    expect(humanizeError(err, 'Failed to import.')).toBe(
      'This document is too large to save. Split it into shorter documents.',
    );
  });

  it('says how full the project is when that is why', () => {
    const full = {
      'project-full': true,
      'project-max-bytes': 5_000_000_000,
      'project-used-bytes': 4_870_000_000,
    };
    const url = 'http://x/api/v1/documents/d1/media';
    expect(humanizeError({ status: 413, method: 'PUT', url, responseData: full })).toBe(
      "Over the project's file limit (4.9 GB of 5 GB used).",
    );
  });

  it('speaks of the recording when that is what was sent', () => {
    const err = Object.assign(new Error('HTTP 413 Request Entity Too Large at http://x'), {
      status: 413,
      method: 'PUT',
      url: 'http://x/api/v1/documents/d1/media',
    });
    expect(humanizeError(err)).toBe('The recording is over the size limit.');
  });
});

// clients-parity-r2#1: a proxy answers with a page of HTML, or with nothing.
// The server (or what stands before it) was reached all the same.
describe('a refusal with no words of the server', () => {
  it.each([
    [413, 'This document is too large to save. Split it into shorter documents.'],
    [401, 'Your sign-in is no longer valid.'],
  ])('is read by its status %i, never as a server out of reach', (status, words) => {
    const err = httpError(status, 'Unable to read error response');
    expect(isUnreachable(err)).toBe(false);
    expect(humanizeError(err)).toBe(words);
  });

  it('is the network for the dev proxy, whose bodyless 500 says nothing of the server', () => {
    expect(isUnreachable(httpError(500, 'Unable to read error response'))).toBe(true);
  });
});

// REV-R4-UD R2: the clients now wait past core's 30 s query limit, so core's
// own time limit answer reaches the page, worded for a developer. Since SCL7-7
// that is 422 with `code: "query-timeout"`, not 408, which a browser sends
// again by itself. A query core's full queue
// refused (503) says the server is busy, not that it cannot be reached.
describe('a query that took too long or found the server busy', () => {
  const queryError = (status, said) =>
    Object.assign(new Error(`HTTP ${status} ${said} at http://x/api/v1/query`), {
      status,
      method: 'POST',
      url: 'http://x/api/v1/query',
      responseData: { error: said },
    });

  it("says the search took too long, without the server's wording", () => {
    const said =
      'Query exceeded the 30s time limit \u2014 narrow it with more selective clauses or a tighter :scope.';
    const timedOut = queryError(422, said);
    timedOut.responseData.code = 'query-timeout';
    expect(humanizeError(timedOut, 'Failed to search.')).toBe(
      'The search took too long. Narrow it and try again.',
    );
    expect(isQueryTimeout(timedOut)).toBe(true);
  });

  it('takes no other 422 for a time limit', () => {
    const refused = queryError(422, 'Not allowed by the rules of this layer.');
    expect(isQueryTimeout(refused)).toBe(false);
    expect(humanizeError(refused, 'Failed to search.')).not.toBe(
      'The search took too long. Narrow it and try again.',
    );
  });

  it('says the server is busy for a query refused 503', () => {
    const said = 'The server is busy with other large queries. Try again in a moment.';
    expect(humanizeError(queryError(503, said), 'Failed to search.')).toBe(
      'The server is busy. Try again in a moment.',
    );
  });

  it('leaves any other 503 as a server it cannot reach', () => {
    expect(humanizeError(httpError(503, 'Database busy'))).toBe(
      'Failed to reach the server. Check your connection and try again.',
    );
  });

  it('says the server is busy for a write refused with the busy code, whatever its words', () => {
    const busy = (said) =>
      Object.assign(new Error(`HTTP 503 ${said}`), {
        status: 503,
        method: 'PATCH',
        responseData: { error: said, code: 'database-busy' },
      });
    for (const said of ['Database busy, please retry', 'Anything else']) {
      expect(humanizeError(busy(said))).toBe(
        'The server is busy with another change. Try again shortly.',
      );
    }
    // A write the server never answered is still the network's.
    expect(humanizeError(Object.assign(new Error('HTTP 503'), { status: 503 }))).toBe(
      'Failed to reach the server. Check your connection and try again.',
    );
  });
});

describe('refusalSaid', () => {
  const refused = (error) =>
    Object.assign(new Error('HTTP 403'), { status: 403, responseData: { error } });
  it("gives the server's sentence on a 403 that names no id", () => {
    const said =
      'IGT Assistant is run by Ana, who is not a maintainer of Kalamang. Remove Kalamang from this conversation to go on.';
    expect(refusalSaid(refused(said))).toBe(said);
  });

  it('gives nothing for a sentence that names an id, or for another status', () => {
    expect(
      refusalSaid(
        refused('User c lacks privileges for project 01a11d4c-b229-7000-ae0b-a98abcaa4c99'),
      ),
    ).toBe(null);
    expect(
      refusalSaid(Object.assign(new Error('x'), { status: 409, responseData: { error: 'x' } })),
    ).toBe(null);
    expect(refusalSaid(new Error('HTTP 403'))).toBe(null);
  });
});
