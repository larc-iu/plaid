// Single source of truth for one document's comments, or for one
// vocabulary's (comments on its entries).
//
// Framework-agnostic — no React imports here, mirroring IgtDocument. The React
// bridge lives in useCommentStore.js, and the lit-html island reads this
// directly. That is what lets the Comments tab and the Analyze grid share a
// model instead of passing messages.
//
// Comments are SOCIAL data, not annotation data, which is why this is a
// separate store rather than part of IgtDocument: they are unaudited, they must
// never bump the document version, and they are deliberately absent from the
// document read. Nothing in here goes through `client.withOperation`.

import { clipText } from '../lib/text.js';
import { isGone, isIdTaken, isUnknownOutcome } from '../lib/errors.js';
import { isPendingId, newId, recordSettled } from './pendingIds.js';
import { WriteQueue } from './WriteQueue.js';
import { CommentDrafts } from './commentDrafts.js';
import { t } from '../lib/i18n.js';

// Comments sort oldest-first by (createdAt, id), matching the server's keyset
// order so a locally-inserted comment and a re-fetched page agree.
const byCreated = (a, b) =>
  a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1;

// How often an open live stream is checked for having been closed by the
// server, and the `readyState` a closed one reports.
const LIVE_CHECK_MS = 5000;
// How long the stream is held after its last claim is given up, so the next
// screen's claim finds it open. A tab switch gives up the old screen's claim
// when it unmounts and takes the new one's in an effect React runs a task or
// more later (the Comments tab after an Analyze comment popover, about 60 ms,
// longer while the tab's code loads): closed at once, the stream was opened
// again and every comment read again (H16-UI-CORE-4).
export const LIVE_GRACE_MS = 2000;
const CLOSED = 2;

// An optimistic comment is shown under the id its post names (pendingIds.js),
// pending until the post lands.
export const isPending = (comment) => isPendingId(comment?.id);

/**
 * A composer's text after a refused post: what was posted, back in front of
 * whatever was typed since, so neither is lost. Every host of a thread puts a
 * refused post back through this.
 */
export const withReturnedDraft = (returned, current) =>
  current.trim() ? `${returned}\n\n${current}` : returned;

/**
 * Normalize an SSE comment notification into the camelCase shape the rest of
 * the client uses.
 *
 * SSE `message` payloads are opaque application data and are NOT key-
 * transformed by plaid-client, so a comment event arrives kebab-cased
 * (`entity-id`) while the same fields off `client.comments.list` arrive
 * camelCased (`entityId`). Converting once, here, keeps that asymmetry from
 * leaking into every call site.
 *
 * Returns null for anything that is not a comment event.
 */
export function normalizeCommentEvent(data) {
  if (!data || data.type !== 'comment') return null;
  return {
    action: data.action, // created | updated | deleted
    commentId: data['comment-id'],
    documentId: data['document-id'],
    entityType: data['entity-type'],
    entityId: data['entity-id'],
    authorId: data['author-id'],
  };
}

// The longest comment body the server takes, until GET /info says
// (`limits.commentBodyLength`, `plaid.sql.comment/max-body-length`), or for a
// server that does not. Both sides count UTF-16 code units.
export const COMMENT_BODY_MAX_FALLBACK = 10000;

export class CommentStore {
  /**
   * One of two scopes: a document (`projectId` + `documentId`) or a
   * vocabulary (`vocabId`). A vocabulary is shared across projects and its
   * comments are owned by the vocab layer, so that scope has no project and
   * no live stream.
   */
  constructor({
    client,
    projectId = null,
    documentId = null,
    vocabId = null,
    currentUserId = null,
  }) {
    this._client = client;
    this._projectId = projectId;
    this._documentId = documentId;
    this._vocabId = vocabId;
    this._currentUserId = currentUserId;
    // The id of a post whose answer was lost, by what it posted, so posting
    // the same words again names the same id and cannot store them twice.
    this._unconfirmed = new Map();

    this._byEntity = new Map(); // entityId -> Comment[] (oldest first)
    this._byId = new Map(); // commentId -> Comment
    // authorId -> display name. A comment carries only its author's id (which
    // IS their email), and a thread showing raw emails reads like a mail
    // client. Resolved lazily and cached for the life of the store, since a
    // display name changing mid-session is not worth a re-fetch.
    this._authors = new Map();
    this._loaded = false;
    this._loadError = null;
    this._error = '';
    this._version = 0;
    // Posts, edits and deletes on their way to the server, one at a time in
    // the order they were made, as every other optimistic write is sent. A
    // send whose answer was lost goes again until it is answered, while a
    // screen shows this store (`_resend`).
    this._writes = new WriteQueue({
      onSavingChange: () => this._emit(),
      onOfflineChange: () => this._emit(),
    });
    // Per comment with an edit on its way: the comment as the server holds
    // it, and how many of its edits are on their way (see `edit`).
    this._confirmed = new Map();
    this._bodyMax = COMMENT_BODY_MAX_FALLBACK;
    this._listeners = new Set();
    // What is typed into its threads and not yet sent.
    this.drafts = new CommentDrafts();

    // Optional sink for surfacing errors loudly (a toast). Framework-agnostic:
    // the mount wrapper sets this to notifyError; tests leave it null. Same
    // contract as IgtDocument.onError.
    this.onError = null;
  }

  // ============================================================
  // Subscription (mirrors IgtDocument so useSyncExternalStore is happy —
  // arrow fields keep the identities stable across renders).
  // ============================================================

  subscribe = (listener) => {
    this._listeners.add(listener);
    return () => {
      this._listeners.delete(listener);
    };
  };

  getSnapshot = () => this._version;

  _emit() {
    // An edit typed in a comment that has gone has nothing left to save into.
    this.drafts.keepEditsOf((id) => this._byId.has(id));
    this._version++;
    this._listeners.forEach((fn) => fn());
  }

  // ============================================================
  // Reads
  // ============================================================

  /** The longest body a comment box takes, the server's own cap. */
  get bodyMax() {
    return this._bodyMax;
  }

  get isLoaded() {
    return this._loaded;
  }

  get error() {
    return this._error;
  }

  /** Why the comments could not be read, or null: while there is one, how many
   * there are is not known. */
  get loadError() {
    return this._loadError;
  }

  get documentId() {
    return this._documentId;
  }

  get vocabId() {
    return this._vocabId;
  }

  get currentUserId() {
    return this._currentUserId;
  }

  /** True while a post, edit or delete is on its way. With `subscribe`, the
   * shape `useSavingGuard` watches, so closing the tab asks first. */
  get isSaving() {
    return this._writes.isSaving;
  }

  /** True while a write waits for the server to answer again. */
  get isOffline() {
    return this._writes.isOffline;
  }

  // Queue one write. `send` is the request, `landed(answer)` what becomes of
  // the store when it lands and `refused(err)` when it is refused. Resolves
  // to what either returns.
  //
  // No answer came, even after the client's own resends: the write stays on
  // screen as sending and goes again, after a back-off or at once when the
  // browser says it is back online, for as long as a screen shows this store.
  // A post names its comment's id, so one that had landed is answered
  // `id-taken`. An edit sends the same body again, and a delete that had
  // landed is answered 404. With no screen showing the store, nothing waits:
  // the write is refused (H10, left on purpose).
  _queue(send, landed, refused) {
    let outcome;
    return this._writes
      .push(
        async () => {
          outcome = landed(await send());
        },
        {
          shown: false,
          resendWhenBack: (err) => isUnknownOutcome(err) && this._listeners.size > 0,
          refused: async (err) => {
            outcome = await refused(err);
          },
        },
      )
      .then(() => outcome);
  }

  /** How many comments the document has in total. O(1) — the tab badge reads
   * this on every render, where `all.length` would sort the whole document. */
  get count() {
    return this._byId.size;
  }

  /** Every comment in the document, oldest first. */
  get all() {
    return [...this._byId.values()].sort(byCreated);
  }

  /** How many comments hang off one entity. Drives the grid badge. */
  countFor(entityId) {
    return this._byEntity.get(entityId)?.length ?? 0;
  }

  /** One entity's thread, oldest first. Never null. */
  threadFor(entityId) {
    return this._byEntity.get(entityId) ?? [];
  }

  /**
   * Every thread in the document as `[{ entityType, entityId, comments }]`,
   * ordered by each thread's oldest comment. What the Comments tab renders.
   */
  threads() {
    const out = [];
    for (const [entityId, comments] of this._byEntity) {
      if (!comments.length) continue;
      out.push({ entityId, entityType: comments[0].entityType, comments });
    }
    return out.sort((a, b) => byCreated(a.comments[0], b.comments[0]));
  }

  /**
   * True when the user may edit this comment: its author, while they may write
   * where it lives (`canWrite`). The server checks both, so an author demoted
   * to reader is refused, and is offered nothing here either.
   */
  canEdit(comment, { canWrite = false } = {}) {
    return (
      canWrite &&
      !!this._currentUserId &&
      comment?.authorId === this._currentUserId &&
      !isPending(comment)
    );
  }

  /**
   * True when the user may delete this comment: its author or a maintainer
   * (`canDeleteAny`), in either case while they may write where it lives.
   * Never for a comment the server has not acknowledged yet.
   */
  canDelete(comment, { canWrite = false, canDeleteAny = false } = {}) {
    if (!canWrite || !comment || isPending(comment)) return false;
    return canDeleteAny || this.canEdit(comment, { canWrite });
  }

  /**
   * An author's display name, falling back to their id (an email) until the
   * lookup lands or if it fails. Synchronous so the island can call it during
   * render; `_resolveAuthors` is what fills the cache.
   */
  authorName(userId) {
    return this._authors.get(userId) ?? userId ?? 'Unknown';
  }

  /**
   * Look up display names for any author we have not seen yet, in parallel,
   * and emit once at the end. Failures fall back to the id rather than
   * retrying forever — the same `.catch(() => id)` shape AccessManagement uses.
   */
  async _resolveAuthors() {
    const missing = [...new Set([...this._byId.values()].map((c) => c.authorId))].filter(
      (id) => id && !this._authors.has(id),
    );
    if (!missing.length) return;
    // Claim the ids up front so a second load in flight does not re-request them.
    missing.forEach((id) => this._authors.set(id, id));
    const resolved = await Promise.all(
      missing.map((id) =>
        this._client.users
          .get(id)
          .then((u) => [id, u?.displayName || id])
          .catch(() => [id, id]),
      ),
    );
    let changed = false;
    for (const [id, name] of resolved) {
      if (this._authors.get(id) !== name) {
        this._authors.set(id, name);
        changed = true;
      }
    }
    if (changed) this._emit();
  }

  // ============================================================
  // Loading
  // ============================================================

  /** Take the server's comment cap from /info (cached by the client). */
  _readBodyMax() {
    Promise.resolve()
      .then(() => this._client?.server?.limits?.())
      .then((limits) => {
        const n = limits?.commentBodyLength;
        if (Number.isInteger(n) && n > 0 && n !== this._bodyMax) {
          this._bodyMax = n;
          this._emit();
        }
      })
      .catch(() => {});
  }

  /**
   * Fetch every comment in the document (or on the vocabulary's entries). ONE
   * request paints every badge — the list calls auto-paginate, and the server
   * indexes this read on (document_id, created_at, id) or its vocab twin.
   */
  async load() {
    this._readBodyMax();
    try {
      const all = this._vocabId
        ? await this._client.comments.listInVocab(this._vocabId)
        : await this._client.comments.list(this._projectId, {
            documentId: this._documentId,
          });
      // A post still on its way is not in what was read.
      const read = new Set(all.map((c) => c.id));
      const pending = [...this._byId.values()].filter((c) => isPending(c) && !read.has(c.id));
      this._index([...all, ...pending]);
      this._loaded = true;
      this._loadError = null;
      this._error = '';
      // Deliberately not awaited: badges and bodies render without names, and
      // blocking the whole load on a per-author fetch would delay them for a
      // cosmetic detail. `_resolveAuthors` emits again when the names land.
      this._authorsPromise = this._resolveAuthors();
    } catch (err) {
      this._loadError = err;
      this._fail(t('Failed to load comments'), err);
    }
    this._emit();
  }

  /** Test/refresh hook: resolves once the in-flight author lookups settle. */
  whenAuthorsResolved() {
    return this._authorsPromise ?? Promise.resolve();
  }

  _index(comments) {
    this._byEntity = new Map();
    this._byId = new Map();
    for (const c of [...comments].sort(byCreated)) this._insert(c);
  }

  _insert(comment) {
    this._byId.set(comment.id, comment);
    const list = this._byEntity.get(comment.entityId);
    if (list) list.push(comment);
    else this._byEntity.set(comment.entityId, [comment]);
  }

  _forget(commentId) {
    const existing = this._byId.get(commentId);
    if (!existing) return null;
    this._byId.delete(commentId);
    const list = this._byEntity.get(existing.entityId);
    if (list) {
      const next = list.filter((c) => c.id !== commentId);
      if (next.length) this._byEntity.set(existing.entityId, next);
      else this._byEntity.delete(existing.entityId);
    }
    return existing;
  }

  _fail(label, err) {
    console.error(`${label}:`, err);
    this._error = t('{label}: {error}', { label, error: err?.message || t('Unknown error') });
    // The raw error rides along so the UI can humanize it (statuses, network
    // failures) while keeping the label. Same contract as IgtDocument.
    if (this.onError) this.onError(this._error, err, label);
  }

  clearError() {
    if (!this._error) return;
    this._error = '';
    this._emit();
  }

  // ============================================================
  // Writes
  //
  // All three are optimistic. A comment is small, the failure mode is a
  // visible rollback plus a toast, and a spinner between typing and seeing
  // your own words is the thing that makes a comment box feel slow.
  // ============================================================

  /**
   * Post a comment. `anchorLabel` is what the comment is about, in words
   * (see commentAnchors.anchorCaption): a comment outlives its anchor, and
   * the caption is what it shows once the anchor has been edited away.
   * Returns the created comment, or null if the write failed. A host keeps
   * what was typed until this answers, and puts it back on null.
   */
  post(entityType, entityId, body, anchorLabel = null) {
    const text = String(body ?? '').trim();
    if (!text) return Promise.resolve(null);
    return this._post(entityType, entityId, text, anchorLabel);
  }

  _post(entityType, entityId, text, anchorLabel) {
    // The server's ceiling is 200 code points. A UTF-16 slice could cut an
    // emoji in half, and the server refuses the lone surrogate that leaves.
    const caption = clipText(String(anchorLabel ?? '').trim(), 200).trim() || null;
    const said = `${entityType}\n${entityId}\n${text}`;
    const id = this._unconfirmed.get(said) ?? newId();

    const optimistic = {
      id,
      projectId: this._projectId,
      documentId: this._documentId,
      vocabLayerId: this._vocabId,
      entityType,
      entityId,
      anchorLabel: caption,
      authorId: this._currentUserId,
      body: text,
      createdAt: new Date().toISOString(),
      updatedAt: null,
      edited: false,
    };
    optimistic.updatedAt = optimistic.createdAt;
    this._insert(optimistic);
    this._emit();

    // A post sent again after its answer was lost and answered `id-taken`:
    // that post landed, and it is the comment.
    const send = async () => {
      try {
        return await this._client.comments.create(
          entityType,
          entityId,
          text,
          caption ? { anchorLabel: caption, id } : { id },
        );
      } catch (err) {
        if (isUnknownOutcome(err)) this._unconfirmed.set(said, id);
        if (!isIdTaken(err)) throw err;
        try {
          return await this._client.comments.get(id);
        } catch (readErr) {
          console.error('Could not read a comment that was posted already:', readErr);
          throw err;
        }
      }
    };
    return this._queue(
      send,
      (created) => this._posted(said, id, created),
      (err) => {
        this._forget(id);
        this._fail(t('Failed to post comment'), err);
        this._emit();
        return null;
      },
    );
  }

  // The server's row for a post, in place of the one shown while it went.
  _posted(said, id, created) {
    this._unconfirmed.delete(said);
    recordSettled([[id, created.id]]);
    this._forget(id);
    this._insert(created);
    this._byEntity.get(created.entityId)?.sort(byCreated);
    this._emit();
    // The author's own name may not be cached yet: `_resolveAuthors` runs on
    // load, and on load there were no comments of theirs to resolve.
    this._authorsPromise = this._resolveAuthors();
    return created;
  }

  // The thread on `entityId` as the server has it now.
  async _readThread(entityType, entityId) {
    if (this._vocabId) {
      const all = await this._client.comments.listInVocab(this._vocabId);
      return all.filter((c) => c.entityId === entityId);
    }
    return this._client.comments.list(this._projectId, { entityType, entityId });
  }

  // Put `thread`, just read, in place of what this store holds for `entityId`.
  _replaceThread(entityId, thread) {
    for (const c of this.threadFor(entityId).slice()) if (!isPending(c)) this._forget(c.id);
    // A pending post the server already has comes back under the same id:
    // the server's row takes its place, never a second copy beside it.
    for (const c of [...thread].sort(byCreated)) {
      if (this._byId.has(c.id)) this._forget(c.id);
      this._insert(c);
    }
    this._emit();
    this._authorsPromise = this._resolveAuthors();
  }

  /**
   * Edit a comment's body. Only its author may; the server enforces that.
   * Resolves true when the comment holds the text (already, or now), false
   * when the edit was refused or there is nothing to put it on. A host puts
   * the edited text back on false.
   */
  async edit(commentId, body) {
    const existing = this._byId.get(commentId);
    const text = String(body ?? '').trim();
    if (!existing || !text) return false;
    if (text === existing.body) return true;
    // What the server holds, which a refusal puts back: the comment as it
    // was before the first edit still on its way, or as the last one to land
    // left it. Never the text of an earlier edit, which may be refused too.
    const held = this._confirmed.get(commentId) ?? { comment: { ...existing }, edits: 0 };
    held.edits += 1;
    this._confirmed.set(commentId, held);
    const settle = () => {
      held.edits -= 1;
      if (!held.edits) this._confirmed.delete(commentId);
    };
    Object.assign(existing, { body: text, edited: true });
    this._emit();
    return this._queue(
      () => this._client.comments.update(commentId, text),
      (updated) => {
        settle();
        held.comment = { ...updated };
        Object.assign(existing, updated);
        this._emit();
        return true;
      },
      (err) => {
        settle();
        Object.assign(existing, held.comment);
        this._fail(t('Failed to edit comment'), err);
        this._emit();
        return false;
      },
    );
  }

  /** Delete a comment. The author may delete their own, a maintainer any. */
  async remove(commentId) {
    const removed = this._forget(commentId);
    if (!removed) return false;
    this._emit();
    // A comment already gone: a delete sent again after its answer was lost,
    // or one someone else made first.
    const send = () =>
      this._client.comments.delete(commentId).catch((err) => {
        if (!isGone(err)) throw err;
      });
    return this._queue(
      send,
      () => true,
      (err) => {
        // Put it back where it was rather than dropping the user's words.
        this._insert(removed);
        this._byEntity.get(removed.entityId)?.sort(byCreated);
        this._fail(t('Failed to delete comment'), err);
        this._emit();
        return false;
      },
    );
  }

  // ============================================================
  // Live updates
  // ============================================================

  /**
   * Open the project's SSE stream while something is actually showing comments,
   * and return a function that gives up this caller's claim on it.
   *
   * Refcounted, because the Comments tab and an open thread popover can both
   * want it at once and there should still be ONE connection.
   *
   * Deliberately NOT held for the life of the editor. The stream is
   * project-scoped and carries every audit event in the project, of which we
   * act on the comment ones alone — holding it open for every document anyone
   * has open is a firehose we would mostly discard. It also never goes idle,
   * which is fatal to any test (and this repo's e2e suite has 21 files of them)
   * that waits on `networkidle`.
   *
   * The cost of the trade: a badge count can be stale until the document is
   * reloaded or someone opens a thread. A count is a hint, and it is a cheap
   * one to be slightly behind on.
   *
   * A vocabulary has no stream at all (streams are per project, and a
   * vocabulary belongs to none), so in that scope this is a no-op.
   */
  watchLive() {
    if (!this._projectId) return () => {};
    this._liveRefs = (this._liveRefs || 0) + 1;
    // A claim given up a moment ago (React's StrictMode runs an effect, its
    // cleanup and the effect again, and one tab's claim ends before the next
    // tab's begins) left the stream open: it is the same one.
    clearTimeout(this._closeTimer);
    this._closeTimer = null;
    // The first claim opens the stream, and so does a later one after the
    // server closed it (see `_openLive`). What was said while no stream was
    // open is read in once.
    if (!this._connection) {
      this._openLive();
      if (this._connection && this._loaded) this._catchUp();
    }
    // Nor does a first read that failed stand once comments are shown.
    if (this._loadError) this.load();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this._liveRefs -= 1;
      if (this._liveRefs > 0) return;
      // Closed after a grace, unless a claim came back in it: an aborted
      // stream and a second read of every comment otherwise.
      clearTimeout(this._closeTimer);
      this._closeTimer = setTimeout(() => {
        this._closeTimer = null;
        if (!this._liveRefs) this._closeLive();
      }, LIVE_GRACE_MS);
    };
  }

  // The server closes the stream itself when this reader loses access to the
  // project, and the stream says so only through its `readyState` (2, closed),
  // so it is looked at every few seconds while open. A closed stream is let go
  // of, `isLive` turns false, and subscribers hear it.
  _openLive() {
    try {
      this._connection = this._client.messages.listen(this._projectId, (eventType, eventData) => {
        if (eventType === 'message') this.applyEvent(eventData.data);
      });
    } catch (err) {
      // A stream that will not open is not worth a toast: threads are correct
      // as of the last load, and reopening the document repairs them.
      console.error('Comment live updates unavailable:', err);
      this._connection = null;
      return;
    }
    const connection = this._connection;
    this._liveCheck = setInterval(() => {
      if (connection.readyState !== CLOSED) return;
      this._stopLiveCheck();
      if (this._connection !== connection) return;
      this._connection = null;
      this._emit();
    }, LIVE_CHECK_MS);
  }

  // Read every comment again, quietly: the threads as last loaded still stand
  // when it fails. A post or an edit on its way keeps its own row.
  async _catchUp() {
    try {
      const all = this._vocabId
        ? await this._client.comments.listInVocab(this._vocabId)
        : await this._client.comments.list(this._projectId, { documentId: this._documentId });
      const pending = [...this._byId.values()].filter(isPending);
      if (this._writes.queued > pending.length) return;
      // Nothing was said meanwhile, the usual case: no subscriber is told,
      // since an editor draws its whole document again when it is.
      const next = [...all, ...pending];
      const same =
        next.length === this._byId.size &&
        next.every((c) => JSON.stringify(this._byId.get(c.id)) === JSON.stringify(c));
      if (same) return;
      this._index(next);
      this._emit();
      this._authorsPromise = this._resolveAuthors();
    } catch (err) {
      console.error('Failed to read the comments again:', err);
    }
  }

  _stopLiveCheck() {
    clearInterval(this._liveCheck);
    this._liveCheck = null;
  }

  _closeLive() {
    this._stopLiveCheck();
    try {
      this._connection?.close();
    } catch {
      /* already closed */
    }
    this._connection = null;
  }

  /** True while the live stream is open. */
  get isLive() {
    return !!this._connection;
  }

  /**
   * Apply an SSE comment notification. `data` is the raw (kebab-cased) message
   * payload; anything that is not a comment event for this document is ignored.
   *
   * The event carries no body by design, so this re-reads the one thread it
   * names. That keeps a single serialization shape of a comment and removes any
   * partial-merge logic — at the cost of one small request per remote change,
   * which is the right trade for a feature this chatty.
   */
  async applyEvent(data) {
    const evt = normalizeCommentEvent(data);
    if (!evt || evt.documentId !== this._documentId) return false;
    // Our own writes are already applied optimistically; re-reading on the echo
    // would only make our own comment flicker.
    if (evt.authorId && evt.authorId === this._currentUserId) return false;

    try {
      // Read once this store's own edits and deletes have landed, and again
      // if one was made while the read was on the wire: a thread read before
      // them would put back what they changed.
      const thread = await this._writes.readWhenIdle(() =>
        this._readThread(evt.entityType, evt.entityId),
      );
      // A remote comment can be the first one from this author in this
      // session, whose name `_replaceThread` looks up.
      this._replaceThread(evt.entityId, thread);
      return true;
    } catch (err) {
      // A dropped live update is not worth a toast: the thread is still correct
      // as of the last load, and the next one repairs it.
      console.error('Failed to refresh comment thread:', err);
      return false;
    }
  }
}
