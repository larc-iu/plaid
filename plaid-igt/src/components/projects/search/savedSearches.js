// One person's saved searches in one project, as the Search tab shows them:
// changed on screen at once and written behind it, one at a time. Each is their
// own entry (ownEntries.js) under `igt:search:<project id>:<id>`:
//
//   { id, name, pattern, rows, savedBy, savedAt }
//
// `rows` is the simple form's (keptRows), for a pattern that form wrote. The id
// is minted here and never changes, so that something else can name a saved
// search by it.
//
// A refused write leaves the search on the list, marked as not saved
// (`problemOf`), until `retry` or a new name lands. One changed or deleted
// elsewhere meanwhile (another tab, another computer) is refused, said, and
// shown as it is there: the name given here goes.
//
// The list outlives the tab, so one saved just before leaving is written, and
// while one is refused the page asks before it closes, whatever it shows.

import { uuidv7 } from '@larc-iu/plaid-client';
import { holdDocument } from '@ui/hooks/useSavingGuard.js';
import { WriteQueue } from '@ui/domain/WriteQueue.js';
import { compareNames } from '@ui/domain/collation.js';
import { humanizeError, isUnknownOutcome, statusOf } from '@ui/lib/errors.js';
import { notifyError } from '@ui/lib/notify.js';
import { t } from '@ui/lib/i18n.js';
import { ownEntries } from '../ownEntries.js';

class SavedSearches {
  constructor(store, userId) {
    this._store = store;
    this._userId = userId;
    this._searches = new Map();
    // The version of each the server holds.
    this._versions = new Map();
    // Those not written as they stand, and why a write of one was refused.
    this._unsaved = new Map();
    this._refused = new Map();
    this._queue = new WriteQueue();
    this._queue.subscribe(() => this._changed());
    this._snapshot = 0;
    this._listeners = new Set();
    this._letGo = null;
  }

  // The shape useSavingGuard and SaveStatus watch.
  subscribe = (fn) => {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  };
  getSnapshot = () => this._snapshot;
  get isSaving() {
    return this._queue.isSaving;
  }
  get isOffline() {
    return this._queue.isOffline;
  }
  get holdsUnsaved() {
    return this._refused.size > 0;
  }
  _changed() {
    this._snapshot += 1;
    if (this.holdsUnsaved) this._letGo ??= holdDocument(this);
    else {
      this._letGo?.();
      this._letGo = null;
    }
    this._listeners.forEach((fn) => fn());
  }

  /** The searches by name. */
  get list() {
    return [...this._searches.values()].sort((a, b) => compareNames(a.name, b.name));
  }

  /** Why a search is not saved, or null. */
  problemOf(id) {
    return this._refused.get(id) ?? null;
  }

  /** Whether a search waits for the server to be reachable. */
  isWaiting(id) {
    return this.isOffline && this._unsaved.has(id);
  }

  /** Read the searches again. One not written yet stays as it is here. */
  async load() {
    this._show(await this._queue.readWhenIdle(() => this._store.list()));
  }
  _show(read) {
    this._searches = new Map(read.map(({ value }) => [value.id, value]));
    for (const { value, version } of read) {
      if (!this._unsaved.has(value.id)) this._versions.set(value.id, version);
    }
    for (const [id, search] of this._unsaved) this._searches.set(id, search);
    this._changed();
  }

  /** Save a pattern under a name. `rows` is the simple form's, if it wrote it. */
  save({ name, pattern, rows }) {
    this._put({
      id: uuidv7(),
      name,
      pattern,
      ...(rows ? { rows } : {}),
      savedBy: this._userId,
      savedAt: new Date().toISOString(),
    });
  }

  rename(id, name) {
    const search = this._searches.get(id);
    if (search && search.name !== name) this._put({ ...search, name });
  }

  /** Write the refused ones again. */
  retry() {
    for (const id of this._refused.keys()) this._put(this._unsaved.get(id));
  }

  _put(search) {
    const { id } = search;
    this._searches = new Map(this._searches).set(id, search);
    this._unsaved.set(id, search);
    let sent = false;
    this._queue.push(
      async () => {
        // One renamed or deleted before its turn is not written. One already
        // sent goes again as it was: the store knows its own write by that.
        if (!sent && this._unsaved.get(id) !== search) return;
        sent = true;
        this._versions.set(id, await this._store.save(search, this._versions.get(id) ?? 0));
        if (this._unsaved.get(id) !== search) return;
        this._unsaved.delete(id);
        this._refused.delete(id);
      },
      {
        shown: false,
        resendWhenBack: isUnknownOutcome,
        refused: async (err) => {
          if (this._unsaved.get(id) !== search) return;
          if (statusOf(err) === 409) {
            this._unsaved.delete(id);
            this._refused.delete(id);
            notifyError(t('This search was changed or deleted in another tab or browser.'));
            this._show(await this._store.list());
            return;
          }
          const message = humanizeError(err, t('Failed to save the search.'));
          this._refused.set(id, message);
          notifyError(message, t('“{name}” is not saved', { name: search.name }));
        },
      },
    );
    this._changed();
  }

  remove(id) {
    const search = this._searches.get(id);
    this._searches = new Map(this._searches);
    this._searches.delete(id);
    this._unsaved.delete(id);
    this._refused.delete(id);
    const send = async () => {
      await this._store.remove(id);
      // A refused rename before it may have read the list with this one still in it.
      this._searches = new Map(this._searches);
      this._searches.delete(id);
    };
    this._queue.push(send, {
      resendWhenBack: isUnknownOutcome,
      refused: (err) => {
        // It is still there, also when the list cannot be read again.
        if (!this._searches.has(id)) this._searches = new Map(this._searches).set(id, search);
        this._changed();
        notifyError(
          humanizeError(err, t('Try again in a moment.')),
          t('“{name}” is not deleted', { name: search.name }),
        );
      },
      resync: async () => this._show(await this._store.list()),
    });
    this._changed();
  }
}

const lists = new WeakMap(); // client -> Map from "user project" to its list

/** `userId`'s saved searches in a project, the same list every time. */
export const savedSearchesFor = (client, userId, projectId) => {
  if (!lists.has(client)) lists.set(client, new Map());
  const mine = lists.get(client);
  const key = `${userId} ${projectId}`;
  if (!mine.has(key)) {
    const store = ownEntries(client, userId, `igt:search:${projectId}:`);
    mine.set(key, new SavedSearches(store, userId));
  }
  return mine.get(key);
};
