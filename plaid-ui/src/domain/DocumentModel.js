// The lifecycle every editable document shares, whichever app's linguistics sit
// on top: the raw document and who is writing it, a subscription a React hook
// or a vanilla island can follow, the write queue (WriteQueue.js) that runs
// each mutation as one logical operation in the order it was made and resyncs
// on failure, the optimistic raw patch, reload in place, and the snapshot
// beside the live document. What a document MEANS (its layers, rows, and every
// mutation) is the subclass's.
//
// Imports siblings with no imports but each other's, lib/errors.js,
// plaid-client's provenance.js and metadataOps.js by path, which import only
// each other and roles.js, which imports nothing, and lib/i18n.js, the
// language, which imports i18next and React by name. plaid-ud's node suite
// reaches this file by relative path, where no alias resolves, so those
// packages are found from the app as plaid-igt/e2e/live/aliasHooks.mjs finds
// them. Errors leave through `onError`.

import {
  isChangedElsewhere,
  isDatabaseBusy,
  isGone,
  isIdTaken,
  isUnknownOutcome,
  statusOf,
} from '../lib/errors.js';
import { nameTakenMessage } from '../lib/documentNames.js';
import { msg, t } from '../lib/i18n.js';
import {
  AUTO,
  LTR,
  RTL,
  readTextDirection,
  resolveDirection,
  textDirectionOps,
  withTextDirection,
} from './textDirection.js';
import { WriteQueue } from './WriteQueue.js';
import { draftOf, keepUnchanged, peek } from './rawCopy.js';
import {
  isReviewed,
  readConfidenceThreshold,
  writerPolicy,
} from '../../../plaid-client-js/src/provenance.js';
import {
  applyMetadataOps,
  mergeMetadata,
  metadataOps,
} from '../../../plaid-client-js/src/metadataOps.js';
import { followIds, recordSettled, settleIds, settledId } from './pendingIds.js';
import { uuidv7 } from '../../../plaid-client-js/src/ids.js';
import { sameConfig } from './configCells.js';
import { DOCUMENT_DELETED, asDeletedDocument } from './permissions.js';
import {
  changesEntities,
  createdIdsOf,
  footprintOf,
  namesAnyOf,
  pendingIdsOf,
  resendable,
} from './rebase.js';

// The row lists a layer holds, and the client resource each kind of row is
// written through (`_rowsById`, `_sendValue`, `_stampRows`).
const ROW_LISTS = ['tokens', 'spans', 'relations'];
const ROW_KINDS = { text: 'texts', token: 'tokens', span: 'spans', relation: 'relations' };

// The audit label every heal write of a reconcile pass folds under, until the
// pass names what it changed (see `describeReconcile`).
const RECONCILE_LABEL = 'Repair on open'; // i18n-ignore: an audit label, sent to the server
// The label a pass that failed partway ends with: what it wrote is only part
// of any repair a fuller label would name.
const RECONCILE_INTERRUPTED_LABEL = 'Repair on open (interrupted)'; // i18n-ignore: an audit label

// What an edit planned on an out-of-date document is refused with, unsent: the
// conflict the edit before it met, so every screen words it the same way.
// `unsent` tells it from a refusal the server made.
const conflictError = () =>
  Object.assign(new Error('HTTP 409 The document has changed since this edit was made.'), {
    status: 409,
    unsent: true,
  });

// What an edit that names a row made by a refused edit is refused with,
// unsent: the server would refuse the id it names, which it never made.
// lib/errors.js words it by this message.
const dependencyError = () =>
  Object.assign(new Error('HTTP 400 The edit this one depends on was not saved.'), {
    status: 400,
    unsent: true,
  });

// What every edit is refused with once the document is known to be deleted
// (`_documentGone`), unsent. `deleted` lets the screen tell it from a refusal
// the server made.
const DELETED = msg('This document was deleted.');
const deletedError = () => Object.assign(new Error(t(DELETED)), { deleted: true });

// Whether a read of the document was refused because it is gone: 404, or the
// core's 403 for an id it cannot place in a project (`unresolved`, the
// ruling on unknown ids).
const isDocumentGone = (err) =>
  statusOf(err) === 404 || (statusOf(err) === 403 && err?.responseData?.unresolved === true);

// How many waiting edits keep the document they were made on, for telling
// whether a change elsewhere touched them (rebase.js). One past that is
// treated as touched: a long offline queue must not hold a copy of the
// document per edit.
const KEEP_BASES = 16;

// "Failed to create relation" is the error label; "Create relation" is the
// operation the audit log shows for it, unless the screen named it (`labelled`).
//
// So a write's label is the English message, marked msg() where it is
// written: the audit log is told the English, and the screen is shown its
// translation (`shown`).
const shown = (label) => t(label);

function operationLabel(errorLabel) {
  const s = String(errorLabel).replace(/^Failed to\s+/i, '');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// What the document says while an edit waits for someone else's lock on it
// to go (WriteQueue `resendWhileLocked`). Not "try again": it goes again
// by itself.
// A message: the place that shows it calls t().
export const LOCKED_WAITING = msg(
  'This document is being edited right now (by another user or a service). Saving once it is free.',
);

// A refusal for someone else's lock on the document, which goes again by
// itself. Not the client's own lock lapsing (DocumentLockLost).
const isLockedByOther = (err) => statusOf(err) === 423 && err?.name !== 'DocumentLockLost';

// How often a document a screen holds reads its project again.
const PROJECT_READ_EVERY_MS = 60_000;

const ROLE_LISTS = ['maintainers', 'writers', 'readers'];

// The project with `userId` in none of its role lists.
const withoutMember = (project, userId) => {
  const next = { ...project };
  for (const key of ROLE_LISTS) {
    if (Array.isArray(project[key])) next[key] = project[key].filter((id) => id !== userId);
  }
  return next;
};

export class DocumentModel {
  // The public writes a subclass declares, by name. `wrapWrites`, called once
  // under the class, puts each through `_runWrite`. A census test holds every
  // public async method of each model to this list or to its exempt list.
  static WRITES = [];

  static wrapWrites() {
    for (const name of this.WRITES) {
      const write = this.prototype[name];
      this.prototype[name] = function (...args) {
        return this._runWrite(name, write, args);
      };
    }
  }

  // Read a document and what it is shown beside, and wrap them in this class.
  // `project` is the project, a read of it the caller already started (a
  // promise), or null. `asOf` (an ISO timestamp) reads a past state for
  // read-only viewing, null the live document. `user` makes the document
  // write as that person (see `writer`). The document is read beside what
  // `_loadBeside` reads.
  static async load(
    client,
    { projectId, documentId, asOf = null, project = null, user = null } = {},
  ) {
    const beside = this._loadBeside(client, { projectId, asOf, project });
    const read = asOf
      ? client.documents.get(documentId, true, asOf)
      : client.documents.get(documentId, true);
    const [own, raw] = await Promise.all([beside, read]);
    return new this({ raw, client, projectId, user, asOf, ...own });
  }

  // What a subclass reads beside the document as it loads, as constructor
  // arguments, the project among them. By default only the project, as given.
  static async _loadBeside(client, { project }) {
    return { project: await project };
  }

  constructor({ raw, client = null, projectId = null, project = null, user = null, asOf = null }) {
    this._raw = raw;
    this._client = client;
    this._projectId = projectId;
    // The project (its ACL and config) and the person writing ({ id, isAdmin }),
    // for the provenance convention the subclass's `writer` reads. Null = a
    // verifier: scripts, imports, tests.
    this._project = project;
    this._user = user;
    // The policy `writer` last built, kept while the writer is the same.
    this._writer = null;
    // Which snapshot this document was read at (null = live). `_reload` reads
    // at it, so a resync during time travel stays on the snapshot instead of
    // silently jumping to live data.
    this._asOf = asOf;
    // `_version` is the subscription snapshot: it bumps on EVERY emit, including
    // the isSaving and error toggles that change no document data. Derived
    // values key on `_dataVersion` instead, which bumps only when `_raw`
    // changes, so a transient saving re-render does not rebuild a grid and
    // jitter the focused cell.
    this._version = 0;
    this._dataVersion = 0;
    this._listeners = new Set();
    this._derivedCache = new Map();
    this._error = '';
    this._errorCause = null;
    // A refusal whose conflict the screen reports itself (`handlesConflicts`):
    // `errorCause` still gives it, `error` says nothing.
    this._handledCause = null;
    // The queue behind `_queueWrite`. A write starting clears the last error.
    this._writes = new WriteQueue({
      onSavingChange: (saving) => {
        if (saving) {
          this._dropError();
          this._handledCause = null;
        }
        this._emit();
      },
      reloadDrained: () => this._reloadDrained(),
      onOutOfStep: (err) => this._reportOutOfStep(err),
      onOfflineChange: () => this._emit(),
      onBusyChange: () => this._emit(),
      // An edit waiting out another's lock says so where a refusal would,
      // and stops saying so once it is sent. A new data version too, since a
      // screen that draws `error` with its data (igt's grid) draws only then.
      onLockedChange: (locked) => {
        if (locked) {
          this._error = t(LOCKED_WAITING);
          this._errorCause = null;
        } else if (this._error === t(LOCKED_WAITING)) {
          this._dropError();
        }
        this._lockChanges++;
        this._emit();
      },
    });
    // The version of the document on screen: the last read's, moved on by this
    // page's own writes. Every queued write claims it (`_claimShown`).
    this._shownVersion = raw?.version ?? null;
    // The patches an edit showed, until its send starts (`_queueWrite`), so a
    // refetch can show them again on top of what it read (`_showUnsent`).
    // `_patches` holds the ones applied since the last write was queued. A
    // patch no write claims in the same turn (a send settling its ids) is
    // dropped, since what it shows is on the server already.
    this._patches = [];
    this._unsent = [];
    // How many screens show this document right now (`hold`).
    this._holds = 0;
    // How many times a read of the project changed it (`refreshProject`).
    this._projectReads = 0;
    // How often an edit started or stopped waiting out another's lock
    // (`onLockedChange`), which moves `dataVersion` too.
    this._lockChanges = 0;
    // How often an error was cleared (`_dropError`), which moves `dataVersion`
    // too, so a screen that draws `error` with its data draws it away.
    this._errorClears = 0;
    // The History label a screen gave the writes it is making (`labelled`).
    this._operation = null;
    this._conflictHandled = false;
    this._byEntity = false;
    // The writes a `cellWrite` queues, each with its refusal once it has one.
    this._cellScope = null;
    // The document before the first patch of the edit being made, until its
    // write is queued (`_queueWrite`), and whether any of its patches changed
    // what the subclass keeps beside the document (`_changesBeside`).
    this._patchBase = null;
    this._patchesBeside = false;
    // What the subclass kept beside the document before that first patch
    // (`_besideState`).
    this._patchBesideBase = null;
    // The pending ids of rows made by edits that were refused: the server
    // never made them, and an edit that names one is refused unsent.
    this._refusedIds = new Set();
    // Whether a read of the document found it deleted (`_documentGone`).
    this._deleted = false;
    // The screen's error channel, `(message, err, label)`: the label is what
    // was being done and `err` the client's error, for the screen to word.
    // Null until the screen wires it. The domain layer shows nothing itself.
    this.onError = null;
  }

  get version() {
    return this._version;
  }
  /** The document's data version, which a new copy of the project also moves. */
  get dataVersion() {
    return this._dataVersion + this._projectReads + this._lockChanges + this._errorClears;
  }
  get raw() {
    return this._raw;
  }
  get id() {
    return this._raw?.id;
  }
  get name() {
    return this._raw?.name;
  }
  get client() {
    return this._client;
  }
  get projectId() {
    return this._projectId;
  }
  get project() {
    return this._project;
  }
  /** The signed-in user this document was opened for, or null. */
  get user() {
    return this._user;
  }
  get asOf() {
    return this._asOf;
  }
  /** True once a read of the document found it deleted. Nothing writes through it then. */
  get deleted() {
    return this._deleted;
  }
  get isSaving() {
    return this._writes.isSaving;
  }
  // True while the document holds text the server refused and the reader has
  // not yet dismissed, which a reload would lose. A subclass that keeps such
  // text says so. A reload or a closed tab asks first (`useSavingGuard`).
  get holdsUnsaved() {
    return false;
  }
  // True while a refetch after a refused edit waits for the server to be
  // reachable again. The save-status pills say "Can't reach the server, retrying"
  // (or "Offline, retrying" with no network).
  get isOffline() {
    return this._writes.isOffline;
  }
  // True while an edit waits for someone else's lock on the document to go,
  // to be sent once it has. `error` is LOCKED_WAITING meanwhile.
  get isLocked() {
    return this._writes.isLocked;
  }
  // True while an edit waits because another change holds the database.
  get isBusy() {
    return this._writes.isBusy;
  }
  // True once a refetch after a refused edit was given up (the server failed
  // it time after time), until a later one lands: what the screen shows may
  // not be what the server has. WriteQueue's `outOfStep`.
  get outOfStep() {
    return this._writes.outOfStep;
  }
  get error() {
    return this._error;
  }
  // The client's error behind `error` when a write failed, for a screen that
  // words it: a lost answer to a write reads differently from a server that
  // could not be reached, and only the error object says which.
  get errorCause() {
    return this._error ? this._errorCause : this._handledCause;
  }

  /**
   * Which way this document's data is laid out, 'ltr' or 'rtl'. What the
   * document was SET to, and otherwise what its own text says.
   *
   * Every grid in both apps takes its column order from this one value, so a
   * document reads one way throughout rather than sentence by sentence. A
   * single cell still decides for itself: see `domain/textDirection.js`.
   *
   * `body` is the subclass's, and is the baseline text in both apps.
   */
  get textDirection() {
    return this._derived('textDirection', () => {
      // Read again only when the metadata or the text is another: an edit of
      // anything else leaves both as they were (rawCopy.js), and reading the
      // text costs as much as the text is long, on every edit.
      const metadata = this._raw?.metadata;
      const body = this.body ?? '';
      const last = this._directionRead;
      if (last && last.metadata === metadata && last.body === body) return last.direction;
      const direction = resolveDirection(metadata, body);
      this._directionRead = { metadata, body, direction };
      return direction;
    });
  }

  /** What the document was SET to: 'ltr', 'rtl', or 'auto' for "read the text". */
  get textDirectionSetting() {
    return readTextDirection(this._raw?.metadata);
  }

  /**
   * Set or clear the direction override. `AUTO` puts the document back to
   * following its own text.
   *
   * A PATCH of the one key under the reserved namespace, so another app
   * sharing this document keeps its own fields beside it.
   */
  async setTextDirection(value) {
    const next = value === LTR || value === RTL ? value : AUTO;
    if (this.textDirectionSetting === next) return false;
    const label = msg('Failed to save the text direction');
    if (!this._canWrite(label)) return false;
    this._applyRawPatch((raw) => {
      raw.metadata = withTextDirection(raw.metadata, next);
    });
    return this._queueWrite(
      label,
      () => this._client.documents.patchMetadata(this.id, textDirectionOps(next)),
      'Set text direction', // i18n-ignore: an audit label, sent to the server
    );
  }

  /**
   * Rename the document. Optimistic like every other update: the new name is
   * in the raw document before the round trip, so the breadcrumb and the tab
   * strip follow immediately rather than after it. Returns false when the
   * name is blank, unchanged, or the write failed.
   *
   * Here rather than in each app's document because what a document MEANS is
   * the subclass's and what it is CALLED is not: the Details screen all three
   * mount calls this one method.
   */
  async rename(name) {
    const next = this._planRename(name);
    if (!next) return false;
    const label = msg('Failed to rename document');
    if (!this._canWrite(label)) return false;
    this._applyRawPatch((raw) => {
      raw.name = next;
    });
    return this._queueWrite(label, () => this._client.documents.update(this.id, next));
  }

  // The name a rename to `name` writes: trimmed, or null when there is nothing
  // to write because it is blank or already the name. Every writer of a
  // document's name asks this (igt's Details save writes the name beside its
  // fields).
  _planRename(name) {
    const next = (name || '').trim();
    return next && next !== this.name ? next : null;
  }

  /**
   * Copy the document into the same project. NOT optimistic and not a patch of
   * this document: the copy is a different document with a server-minted id,
   * and the caller navigates to it. Resolves to `{ id, name }` for the copy,
   * or null when it failed (the screen has already been told). `mediaError`
   * is set when this document has a recording and the copy has none.
   *
   * Names are unique in a project. A blank `name` asks the server for the
   * first free one after this document's ("Story (2)"), and the result names
   * what the copy was given. A name another document holds is refused: with
   * `onNameTaken` the refusal is handed to it (a dialog says it under the
   * field) instead of the screen's banner.
   *
   * Same project only, and comments do not travel, which is the server's
   * ruling, not this method's choice.
   *
   * It takes its turn in the write queue, so the copy holds every edit made
   * before it. It shows nothing, so a failure takes nothing back.
   */
  async copyTo(name, { onNameTaken = null } = {}) {
    const typed = (name || '').trim();
    const next = typed || this.name;
    let created = null;
    const ok = await this._queueWrite(
      msg('Failed to copy document'),
      async () => {
        try {
          created = typed
            ? await this._client.documents.copy(this.id, next)
            : await this._client.documents.copy(this.id, next, { freeName: true });
        } catch (err) {
          const said = onNameTaken && nameTakenMessage(err);
          if (said) {
            err.reported = true;
            onNameTaken(said);
          }
          throw err;
        }
      },
      // No label: the copy's History then shows the server's description,
      // `Copy "<source>" as "<name>"`, where a label would say only "Copy
      // document".
      null,
      { shown: false },
    );
    if (!ok || !created?.id) return null;
    const copy = { ...created, name: created.name ?? next };
    // The server copies the recording after the copy commits and answers no
    // error for it when the request carried an Idempotency-Key (every request
    // the client sends) or was answered again after a lost answer, so the
    // copy is read to see whether it has one (H2-6-1).
    if (this.raw?.mediaUrl && !copy.mediaError) {
      try {
        const read = await this._client.documents.get(copy.id);
        if (!read?.mediaUrl) copy.mediaError = t('The recording was not copied.');
      } catch {
        // Unknown either way: the copy is made, and nothing is said of its recording.
      }
    }
    return copy;
  }

  /**
   * Hold this document while a screen shows it. Returns the release.
   *
   * Once no screen holds it, a refetch has nothing left to put right: a
   * refetch after a refusal stops, even one retrying while offline. What the
   * queue holds is still sent, a send waiting for the network included, for
   * as long as the page is open, and useSavingGuard keeps the close-tab
   * question on until it has landed.
   *
   * The release takes effect a moment later, so a screen that lets go and
   * holds again at once (StrictMode, a remount) is not let go at all. Held
   * again after a refetch was left undone, the document refetches.
   */
  hold() {
    this._holds += 1;
    if (this._writes.hold()) {
      this._reload().catch((err) => console.error('Reload on coming back failed:', err));
    }
    if (this._holds === 1) this._watchProject();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this._holds -= 1;
      if (this._holds === 0) this._unwatchProject?.();
      setTimeout(() => {
        if (this._holds !== 0) return;
        this._writes.letGo();
      }, 0);
    };
  }

  // While a screen holds the document, its project is read again on a return
  // to the tab and every minute on a visible tab: whose work is reviewed
  // (`plaid.review`) decides what every next edit and approval is stamped
  // with, and an app's settings (a closed tagset) what a cell takes
  // (H11-MULTI-2).
  _watchProject() {
    if (typeof document === 'undefined' || this._unwatchProject) return;
    const read = () => {
      if (document.visibilityState === 'visible') this.refreshProject();
    };
    document.addEventListener('visibilitychange', read);
    const timer = setInterval(read, PROJECT_READ_EVERY_MS);
    this._unwatchProject = () => {
      document.removeEventListener('visibilitychange', read);
      clearInterval(timer);
      this._unwatchProject = null;
    };
  }

  /**
   * Read the project again (see `_watchProject`; every refetch reads it too).
   * A past state keeps the project it has, since a project has no past state.
   * Quiet on failure: the copy stays as it was. Answers whether it changed.
   */
  async refreshProject() {
    return this._takeProject(await this._readProject());
  }

  /**
   * Keep a new copy of the project, wherever it was read (`refreshProject`, a
   * subclass's `_adoptReload`), and tell the screen: who may write is read off
   * it, so a member demoted while the page is open gets the read-only page at
   * once. Answers whether it changed.
   */
  _takeProject(project) {
    // A deleted document keeps its project marked so (permissions.js), so
    // every screen over it is read-only for everyone, an admin included,
    // and says why, whatever a later read of the project says.
    if (project && this._deleted) project = asDeletedDocument(project);
    if (!project) return false;
    const marked = !!project[DOCUMENT_DELETED] === !!this._project?.[DOCUMENT_DELETED];
    if (marked && sameConfig(project, this._project)) return false;
    this._project = project;
    this._adoptProject(project);
    // A new data version, so what is derived from the project is derived
    // again. `_dataVersion` itself is left alone, since a reload takes a bump
    // of it during its fetch for an edit and would then not show what it
    // fetched.
    this._projectReads++;
    this._derivedCache.clear();
    this._emit();
    return true;
  }

  // The project as the server has it now. Refused outright (403) means this
  // person holds no role in it any more (an admin reads every project), so
  // the copy kept is the one they hold no role in. Any other failure keeps
  // the copy as it was.
  async _readProject() {
    if (!this._client?.projects?.get || !this._projectId || this._asOf) return null;
    try {
      return await this._client.projects.get(this._projectId);
    } catch (err) {
      if (statusOf(err) === 403 && this._project && this._user?.id) {
        return withoutMember(this._project, this._user.id);
      }
      console.warn('Could not read the project again:', err);
      return null;
    }
  }

  // What the subclass takes from a new copy of the project, beside keeping it.
  _adoptProject(project) {
    void project;
  }

  /**
   * Run `fn`, and give every write it queues `operation` as its History
   * label, in place of the one the mutation names itself. For a screen that
   * knows what the edit means to the person making it ("Gloss of dogs in
   * sentence 3: DOG") where the mutation knows only its field ("Update
   * Gloss"). Only the writes queued before `fn` first awaits are labelled,
   * which is every mutation's own write. Returns what `fn` returns.
   */
  labelled(operation, fn) {
    const outer = this._operation;
    this._operation = operation || outer;
    try {
      return fn();
    } finally {
      this._operation = outer;
    }
  }

  /**
   * Run `fn`, whose writes are made by a screen that shows a conflict itself
   * (a cell that keeps the other user's value with the typed one under it).
   * When one of them is refused for a conflict (409), `onError` is not called
   * and `error` stays empty, so no second toast or banner contradicts it.
   * `errorCause` still gives the refusal. The same scope as `labelled`.
   * Returns what `fn` returns.
   */
  handlesConflicts(fn) {
    const outer = this._conflictHandled;
    this._conflictHandled = true;
    try {
      return fn();
    } finally {
      this._conflictHandled = outer;
    }
  }

  /**
   * Run `fn`, a grid cell's write, inside `handlesConflicts`, and answer what
   * became of it: `{ landed: true, value }`, where `value` is what `fn`
   * answered, or `{ landed: false, status, error, readBack }`.
   * `error` is the refusal of a write `fn` queued, its own and not a later
   * write's. `readBack` says the document was read again after the refusal,
   * so what it holds is what the server holds. A write whose answer was lost
   * is sent again until it is answered (`resendWhenBack`), so it never ends
   * here unknown. `since` is when the document the edit was made on was last
   * changed (its `timeModified`), so a toast can look for who changed it
   * since. The cell engine (cells/CellEngine.js) takes it from here.
   *
   * With `engine`, a cell engine settles the outcome and says what became of
   * a conflict or a value whose row was deleted meanwhile, so the document
   * says nothing of its own for either. Without it (a cell with no engine
   * behind it), the document reports them as any refused write.
   */
  cellWrite(fn, { engine = false } = {}) {
    const outer = this._cellScope;
    const scope = [];
    scope.engine = engine;
    const since = this._raw?.timeModified ?? null;
    this._cellScope = scope;
    let answer;
    try {
      answer = this.handlesConflicts(fn);
    } finally {
      this._cellScope = outer;
    }
    return Promise.resolve(answer).then((value) => {
      const failed = scope.find((w) => w.error);
      if (value !== false && !failed) return { landed: true, value };
      const error = failed?.error ?? null;
      return {
        landed: false,
        status: statusOf(error) ?? null,
        error,
        readBack: !this.outOfStep,
        since,
      };
    });
  }

  /**
   * Run `fn`, whose writes are values on a token that leave its extent as it
   * is (igt's glosses), and opt them in to the rule by entity when one is
   * refused because the document moved on: it goes again by itself when
   * nothing that changed touches what it writes, a change in its own layer
   * included (rebase.js `untouched`). Every other write goes again only when
   * what changed is all in layers it neither reads nor writes (`apart`). A
   * write in the scope that moves a token or the text gets the rule by layer
   * all the same. The same scope as `labelled`. Returns what `fn` returns.
   */
  resendsByEntity(fn) {
    const outer = this._byEntity;
    this._byEntity = true;
    try {
      return fn();
    } finally {
      this._byEntity = outer;
    }
  }

  // ----- subscription bridge (useSyncExternalStore-compatible) -----
  // Arrow-field properties so identities stay stable across renders of the
  // same instance.
  subscribe = (listener) => {
    this._listeners.add(listener);
    return () => {
      this._listeners.delete(listener);
    };
  };

  getSnapshot = () => this._version;

  _emit() {
    this._version++;
    this._listeners.forEach((fn) => fn());
  }

  // Operation and validation errors go to the screen's `onError`. `_error` is
  // still tracked so callers can branch on outcome and the same sticky message
  // is not reported twice.
  setError(message) {
    if (this._error === message) return;
    this._error = message;
    this._errorCause = null;
    if (message && this.onError) this.onError(message);
    this._emit();
  }

  // A guard's refusal of an edit, said every time, as a refused write is: the
  // same gesture refused twice in a row is answered twice, where `setError`,
  // for a message that stands, says it once. Answers false, for the guard to
  // return.
  refuse(message) {
    this._error = message;
    this._errorCause = null;
    if (this.onError) this.onError(message);
    this._emit();
    return false;
  }

  clearError() {
    if (!this._error) return;
    this._dropError();
    this._emit();
  }

  // `error` emptied, with a new data version when it held something (see
  // `_errorClears`). The caller emits.
  _dropError() {
    if (!this._error) return;
    this._error = '';
    this._errorClears++;
  }

  // A value derived from `_raw`, computed once per data version. Every cached
  // getter in a subclass goes through here, so nothing can be served stale
  // after a patch or a reload.
  _derived(key, compute) {
    const hit = this._derivedCache.get(key);
    if (hit && hit.version === this._dataVersion) return hit.value;
    const value = compute();
    this._derivedCache.set(key, { version: this._dataVersion, value });
    return value;
  }

  // Drop the values `_derived` holds under `keys` (every one when none are
  // named), for a subclass whose derivations read something it keeps beside
  // `_raw` that just changed without a new data version.
  _invalidate(...keys) {
    if (keys.length === 0) this._derivedCache.clear();
    else for (const key of keys) this._derivedCache.delete(key);
  }

  // How a declared write runs (`WRITES`): with every id it is handed
  // settled, so an id the screen held from before the server answered (a
  // row made a moment ago, see pendingIds.js) names the same row after it.
  // A subclass that guards its writes overrides it.
  _runWrite(name, write, args) {
    return write.apply(this, args.map(followIds));
  }

  // ----- row writes every model makes the same way -----
  // Keyed on a row's id and the kind of row it is, which is structure: no
  // helper here reads what a layer means.

  // The rows of `raw` under `ids` (an id or several), by id: a text, a token,
  // a span or a relation, at any depth of the layer tree. A row not found is
  // left out. Stops walking once every id is found.
  //
  // On a patch's copy, the lists are looked through without copying them
  // (rawCopy.js `peek`), and only a list a row is found in is read through
  // the copy, so the row answered is the copy's, for the patch to change.
  _rowsById(raw, ids) {
    const want = new Set(typeof ids === 'string' ? [ids] : ids);
    const found = new Map();
    const wanted = (row) => row && want.has(row.id) && !found.has(row.id);
    const walk = (layers) => {
      for (const layer of Array.isArray(layers) ? layers : []) {
        if (found.size === want.size) return;
        if (!layer || typeof layer !== 'object') continue;
        if (wanted(peek(layer, 'text'))) found.set(layer.text.id, layer.text);
        for (const key of ROW_LISTS) {
          const rows = peek(layer, key);
          if (!Array.isArray(rows)) continue;
          for (let i = 0; i < rows.length; i += 1) {
            if (wanted(rows[i])) found.set(rows[i].id, layer[key][i]);
          }
        }
        for (const key of Object.keys(layer)) {
          if (key.endsWith('Layers')) walk(layer[key]);
        }
      }
    };
    if (want.size) walk(raw?.textLayers);
    return found;
  }

  // A person's edit of row values, shown in one patch: each `{ id, value,
  // ops }` sets the row's value (left as it is when `value` is undefined)
  // and applies the metadata ops (the writer's stamp and the edit's own) to
  // the row it shows, as the server applies them to the one it keeps.
  _showValues(writes) {
    this._applyRawPatch((next) => {
      const rows = this._rowsById(
        next,
        writes.map((w) => w.id),
      );
      for (const { id, value, ops } of writes) {
        const row = rows.get(id);
        if (!row) continue;
        if (value !== undefined) row.value = value;
        if (ops?.length) row.metadata = applyMetadataOps(row.metadata, ops);
      }
    });
  }

  // The server half of one row's value edit, on a client or a batch `c`: the
  // update (none when `value` is undefined), then the metadata ops. Answers
  // what the update answered. A caller sending ops on a client batches them.
  _sendValue(c, kind, id, value, ops) {
    const api = c[ROW_KINDS[kind]];
    const sent = value === undefined ? undefined : api.update(id, value);
    if (ops?.length) api.patchMetadata(id, ops);
    return sent;
  }

  // One row's value edit sent on the client: the update alone, or the update
  // and the metadata ops in one batch when there are ops, so the document's
  // version bumps once. `id` is the server's.
  _sendValueEdit(kind, id, value, ops) {
    return ops?.length
      ? this._client.batched(async (b) => {
          this._sendValue(b, kind, id, value, ops);
        })
      : this._sendValue(this._client, kind, id, value, ops);
  }

  // One row's value edit made whole: shown at once (`_showValues`), then
  // sent (`_sendValueEdit`). `id` may be pending.
  _writeValue(kind, id, value, ops, label, operation, options) {
    this._showValues([{ id, value, ops }]);
    return this._queueWrite(
      label,
      () => this._sendValueEdit(kind, settledId(id), value, ops),
      operation,
      options,
    );
  }

  // Stamps merged over rows, `[kind, id, fragment]` each (a confirm's, from
  // the writer's confirmStamp): shown in one patch, sent as one batch of
  // metadata patches in the order given.
  _stampRows(entries, label, operation, options) {
    this._applyRawPatch((next) => {
      const rows = this._rowsById(
        next,
        entries.map(([, id]) => id),
      );
      for (const [, id, fragment] of entries) {
        const row = rows.get(id);
        if (row) row.metadata = mergeMetadata(row.metadata, fragment);
      }
    });
    return this._queueWrite(
      label,
      () =>
        this._client.batched(async (b) => {
          for (const [kind, id, fragment] of entries) {
            b[ROW_KINDS[kind]].patchMetadata(settledId(id), metadataOps(fragment));
          }
        }),
      operation,
      options,
    );
  }

  // ----- mutation infrastructure -----

  // Whether a write may go through this document at all. A document read at
  // `asOf` is a past state: nothing writes through it. A screen that let an
  // edit reach one would otherwise write a plan made against the past into
  // the current document. Says why on the error channel when it refuses.
  _canWrite(label) {
    if (!this._asOf && !this._deleted) return true;
    const err = this._deleted
      ? deletedError()
      : new Error(t('An earlier state of the document cannot be edited.'));
    this._error = t('{label}: {error}', { label: shown(label), error: err.message });
    this._errorCause = err;
    if (this.onError) this.onError(this._error, err, shown(label));
    this._emit();
    return false;
  }

  // Report a failed write. The queue then refetches the document, which takes
  // back whatever the write had shown (`_reloadAfterFailure`).
  //
  // `handled` is a conflict the screen reports itself (`handlesConflicts`).
  _writeFailed(label, err, handled = false) {
    // A refusal the screen says another way, or of a name another document
    // holds, is an answer, not a fault.
    if (err?.reported !== true && !nameTakenMessage(err)) console.error(`${label}:`, err);
    // Held back unsent once the document was found deleted, which was said
    // once already (`_documentGone`), or a refusal the screen says another
    // way (`reported`, such as igt's recording notice): no banner of its own.
    if (handled || err?.deleted || err?.reported === true) {
      this._dropError();
      this._handledCause = err;
      return;
    }
    // A refusal that names what changed elsewhere (igt's link conflicts):
    // the screen says it as a notice, as it says a cell's conflict, with no
    // banner.
    if (err?.notice === true) {
      this._dropError();
      this._handledCause = err;
      if (this.onError) this.onError(err.message, err, shown(label));
      return;
    }
    this._handledCause = null;
    this._error = t('{label}: {error}', {
      label: shown(label),
      error: err.message || t('Unknown error'),
    });
    this._errorCause = err;
    // The raw error rides along so the screen can word it (statuses, network
    // failures) while keeping the "Failed to ..." label as the title.
    if (this.onError) this.onError(this._error, err, shown(label));
  }

  // A refetch was given up (WriteQueue's `onOutOfStep`): the server failed it
  // time after time, for a reason other than the network. The screen still
  // shows what was typed, and may show what the server does not have.
  _reportOutOfStep(err) {
    console.error('The document could not be refetched:', err);
    if (this.onError)
      this.onError(t('Reload the page to see the saved version.'), null, t('Out of date'));
  }

  // An optimistic write in two halves. The caller has already shown the edit
  // (`_canWrite`, then `_applyRawPatch`); `send` makes the server calls, in
  // its turn in the write queue (WriteQueue.js, which says what becomes of the
  // edits made on top of a refused one). A refused send reloads the document,
  // and a reload that fails is tried again until it lands, `isSaving` held
  // all the while, since until then the screen shows what the server lacks.
  // Resolves true when `send` landed, false otherwise. `isSaving` holds while
  // anything is queued.
  //
  // `reload: true` is for the one write whose effect the server works out and
  // the screen cannot replay: the document is refetched once the queue has
  // drained, not straight after the send, because a refetch then would drop
  // the edits still queued behind it from the screen. A send that needs the
  // server's state to go on calls `_reloadInSend` instead.
  //
  // `shown: false` is for a write that put nothing on screen (a copy).
  //
  // `kind` and `ref` go to the write's operation (see the client's
  // beginOperation), for a write that is a kind of operation a reader of the
  // audit log counts, such as igt's guess adoption.
  //
  // `recheck(fresh)` is for an edit the screen checked against the rest of
  // the document before making it (no cycle, both ends there). When the edit
  // is to go on a newer version than it was made on (a refusal and a read
  // since, see `_afterConflict`), it is asked again, on that version before
  // the edit: `fresh` is a document of the subclass's own kind (`_snapshot`)
  // over what was read, with the edits ahead of it shown. False refuses the
  // edit like a conflict, and an Error refuses it with that error, which is
  // asked for even when what changed touches the edit: a refusal with its own
  // words (igt: a segment drawn on a recording since replaced). Without one, only what changed in between is
  // looked at (rebase.js): by layer, or by entity for a write made inside
  // `resendsByEntity`.
  //
  // Every write goes through here, one at a time, so nothing is ever sent
  // beside a send or a refetch: a rename made while an edit is saving is sent
  // after it, and a copy holds the edits made before it.
  //
  // An edit whose answer was lost (no response, 502, 504) is sent again until
  // the server answers (WriteQueue's `resendWhenBack`). Every attempt runs
  // under the same operation id and the same Idempotency-Key seed (the
  // client's `keySeed`), so the requests of the first attempt that landed
  // are answered from what they stored and write nothing twice, and the rest
  // run. The rebase resend after a real conflict is a new write on a new
  // version, and takes a new seed.
  //
  // Aborting `signal` drops the write (WriteQueue): an upload the person
  // cancels. It resolves false with nothing reported, and the document is
  // read again once the queue has drained when any of it had been sent.
  _queueWrite(
    label,
    send,
    named = operationLabel(label),
    { reload = false, shown = true, kind, ref, recheck = null, signal = null } = {},
  ) {
    const operation = this._operation || named;
    const conflictHandled = this._conflictHandled;
    const cellScoped = this._cellScope != null;
    const engineSettles = this._cellScope?.engine === true;
    // A caller that patches first has asked `_canWrite` already. One whose
    // send does all its work is refused here instead.
    const kept = this._unsent.filter((u) => u.base).length;
    const unsent = {
      patches: this._patches,
      stale: false,
      // The document the edit was made on and the one it made, for what it
      // touches (`_untouched`), whether it did so on the server already
      // (`_afterConflict`), and the pending ids it makes and names
      // (`_summary`).
      base: this._patches.length && kept < KEEP_BASES ? this._patchBase : null,
      made: null,
      origin: null,
      footprint: undefined,
      ids: undefined,
      created: undefined,
      // It changed what the subclass keeps beside the document (igt's
      // links), which the rule by layer or entity does not read: sent again
      // only when the subclass's own rule passes it too
      // (`_besideUntouched`). What it kept there before the edit and after,
      // and what the edit was last checked against there.
      beside: this._patchesBeside,
      besideBase: null,
      besideMade: null,
      besideChecked: null,
      recheck,
      // Opted in to the rule by entity (`resendsByEntity`).
      byEntity: this._byEntity,
      // The logical operation every attempt of it joins, and the seed of
      // their Idempotency-Keys. Not a row's id, so not a pending one
      // (pendingIds.js): an operation is never settled.
      groupId: uuidv7(),
      keys: this._client?.keySeed?.() ?? null,
    };
    if (unsent.base) unsent.made = this._raw;
    if (unsent.base && unsent.beside) {
      unsent.besideBase = this._patchBesideBase;
      unsent.besideMade = this._besideState();
      unsent.besideChecked = unsent.besideBase;
    }
    this._patches = [];
    this._patchBase = null;
    this._patchesBeside = false;
    this._patchBesideBase = null;
    if (!this._canWrite(label)) return Promise.resolve(false);
    const cell = this._cellScope ? { error: null } : null;
    this._cellScope?.push(cell);
    this._unsent.push(unsent);
    let conflict = false;
    const run = async () => {
      // The client's own first resend of a write whose answer was lost shows
      // the retrying pill at once, not only once the client gives up and the
      // queue's resends begin (about 13 s in).
      // A refusal because another change holds the database says so too.
      const off = this._client.onRetry?.((info) => {
        if (isUnknownOutcome(info?.error)) this._writes.noteResend();
        else if (isDatabaseBusy(info?.error)) this._writes.noteBusy();
      });
      try {
        return await this._client.withOperation(operation, send, {
          kind,
          ref,
          groupId: unsent.groupId,
          keys: unsent.keys,
          // A create refused 409 id-taken for a row this edit made was made by
          // an earlier send of it, and answers as made (the client).
          minted: this._created(unsent),
        });
      } finally {
        off?.();
      }
    };
    const queued = this._writes.push(
      async () => {
        this._unsent = this._unsent.filter((u) => u !== unsent);
        // The document was found deleted since it was queued.
        if (this._deleted) throw deletedError();
        // Planned on a document that turned out to have changed elsewhere
        // (`_reloadAfterFailure`): refused like the edit that found it out,
        // without being sent, and already off the screen.
        if (unsent.stale) throw unsent.refusal ?? conflictError();
        // It names a row an edit before it made, and that edit was refused.
        if (this._namesRefused(unsent)) throw dependencyError();
        this._claimShown();
        const before = this._checkedVersion();
        try {
          await run();
        } catch (err) {
          // Refused because the document moved on, with none of it written:
          // when what changed does not touch it, it goes again, once, on the
          // new version, as a new write.
          const nothingLanded = before != null && this._checkedVersion() === before;
          const next =
            statusOf(err) === 409 && nothingLanded ? await this._afterConflict(unsent) : null;
          // What it changes beside the document was removed meanwhile (a
          // link deleted elsewhere): never sent again, but refused with what
          // the subclass's rule finds changed, when it words it.
          if (next === null && isGone(err) && unsent.beside) await this._besideRefusal(unsent);
          if (next !== 'resend') throw unsent.refusal ?? err;
          unsent.keys = this._client?.keySeed?.() ?? null;
          this._claimShown();
          await run();
        }
        this._shownVersion = this._client.documentVersions?.[this.id] ?? this._shownVersion;
        if (reload) this._writes.reloadWhenDrained = true;
      },
      {
        shown,
        signal,
        resendWhenBack: (err) => isUnknownOutcome(err),
        resendWhileLocked: isLockedByOther,
        refused: (err) => {
          // A conflict, or what the edit names was deleted meanwhile: either
          // way someone else changed the document. So too an edit its own
          // `recheck` refused (`changedElsewhere`).
          conflict = isChangedElsewhere(err) || err?.changedElsewhere === true;
          if (cell) cell.error = err;
          const created = this._created(unsent) ?? new Set();
          // Refused because a row it makes is there already under the id this
          // page minted, inside a batch the refusal took back whole: that row
          // is made, and the rest of the edit is not. One deleted since is not.
          const made = isIdTaken(err) && !err.responseData?.deleted ? err.responseData?.id : null;
          if (made && created.has(made)) recordSettled([[made, made]]);
          // The rows it made are not on the server otherwise.
          for (const id of created) if (id !== made) this._refusedIds.add(id);
          // Refused for a missing permission: whoever changed this person's
          // role, the page is put in step with it now rather than within the
          // minute (a reader's page offers nothing to edit).
          if (statusOf(err) === 403 && !this._deleted) this.refreshProject();
          // A cell engine shows a conflict, and a refusal for a row deleted
          // meanwhile, itself (cells/CellEngine.js), so neither gets a toast
          // or a banner of its own. A cell with no engine behind it (ud's
          // feature box) is told of neither, so the document says it. A
          // screen that shows conflicts itself outside a cell write
          // (`handlesConflicts`) is told of a 409 only.
          const handled =
            conflictHandled &&
            (cellScoped
              ? engineSettles && (statusOf(err) === 409 || isChangedElsewhere(err))
              : statusOf(err) === 409);
          this._writeFailed(label, err, handled);
        },
        resync: () =>
          unsent.stale || this._deleted ? undefined : this._reloadAfterFailure(conflict),
      },
    );
    // A write dropped before its turn never ran the send above, which is
    // where it leaves `_unsent`.
    return signal
      ? queued.finally(() => {
          this._unsent = this._unsent.filter((u) => u !== unsent);
        })
      : queued;
  }

  // After a refusal for a changed document: read it.
  // - When nothing that changed touches it (rebase.js) and its `recheck`
  //   holds, show it again on top of what was read, with the edits waiting
  //   behind it, and answer 'resend' so it is sent again.
  // - Otherwise null, leaving everything as it was, for the refusal to take
  //   its course.
  async _afterConflict(unsent) {
    if (!unsent.base) return null;
    let updated;
    try {
      updated = await this._fetch();
    } catch (err) {
      console.error('Reading the document after a refusal failed:', err);
      return null;
    }
    // An edit to what the subclass keeps beside the document is judged on
    // that as read now, so it is read before.
    if (unsent.beside) await this._adoptReload(updated);
    if (!this._untouched(unsent, updated)) {
      // Refused all the same, with the edit's own reason when it has one.
      this._recheck(unsent, updated);
      return null;
    }
    // What the subclass keeps beside the document is read again first, so
    // the edit is shown again on top of it, as `_showUnsent` does.
    if (!unsent.beside) await this._adoptReload(updated);
    if (!this._recheck(unsent, updated)) return null;
    let shown = updated;
    try {
      for (const producer of unsent.patches) shown = this._patched(shown, producer);
    } catch (err) {
      console.error('A refused edit could not be shown again:', err);
      return null;
    }
    // The edits waiting behind it were made on the old version as well, and
    // go after it on this one: each is checked as it was.
    this._showUnsent(shown, { recheck: true, keep: true });
    return 'resend';
  }

  // An edit to what is kept beside the document refused because what it
  // names is gone: what is there is read, and the subclass's rule asked only
  // for its words (`unsent.refusal`), never to send it again.
  async _besideRefusal(unsent) {
    if (!unsent.base || unsent.refusal) return;
    try {
      const updated = await this._fetch();
      await this._adoptReload(updated);
      this._untouched(unsent, updated);
    } catch (err) {
      console.error('Reading the document after a refusal failed:', err);
    }
  }

  // Whether `unsent`'s own `recheck` holds on `raw` (the document it would
  // now go on, before it). True for an edit without one. A recheck that
  // answers an Error refuses the edit with it (`unsent.refusal`) rather than
  // with the conflict.
  _recheck(unsent, raw) {
    if (!unsent.recheck) return true;
    try {
      const held = unsent.recheck(this._snapshot(raw, this._asOf));
      if (held instanceof Error) {
        unsent.refusal = held;
        return false;
      }
      return !!held;
    } catch (err) {
      console.error('An edit could not be checked again on the latest version:', err);
      return false;
    }
  }

  // What `unsent` writes, worked out once from the document it was made on
  // and the one it made: its footprint (rebase.js) and the pending ids it
  // makes and names. Null when it was not kept (no patch, or past
  // KEEP_BASES).
  _summary(unsent) {
    if (unsent.ids === undefined) {
      if (!unsent.base || !unsent.made) return null;
      unsent.footprint = footprintOf(unsent.base, unsent.made);
      unsent.ids = pendingIdsOf(unsent.base, unsent.made);
    }
    return { footprint: unsent.footprint, made: unsent.made, ...unsent.ids };
  }

  // The pending ids `unsent` makes, read once, before anything else reads
  // its base: every send asks, so it is not `_summary`'s whole diff. Null
  // when it was not kept.
  _created(unsent) {
    if (unsent.created === undefined) {
      unsent.created = unsent.base && unsent.made ? createdIdsOf(unsent.base, unsent.made) : null;
    }
    return unsent.created;
  }

  // Whether `unsent` names a row an edit refused before it made.
  _namesRefused(unsent) {
    if (this._refusedIds.size === 0) return false;
    // The whole diff only when the edit names a refused id at all: one
    // refused create would otherwise cost every later send of the page a
    // read of the whole document twice (REV-FX-UI F1).
    if (!unsent.made || !namesAnyOf(unsent.made, this._refusedIds)) return false;
    const summary = this._summary(unsent);
    if (!summary) return false;
    for (const id of summary.named) {
      if (!summary.created.has(id) && this._refusedIds.has(id)) return true;
    }
    return false;
  }

  // Whether nothing that changed between the document `unsent` was last
  // checked against and `now` touches what it writes, by layer or, when it
  // was opted in, by entity (rebase.js `resendable`). From then on it is
  // checked against `now`.
  //
  // An edit that changed what the subclass keeps beside the document is
  // judged there by the subclass's own rule (`_besideUntouched`), and in the
  // document by this one only when it changed the document as well (a link
  // that also makes the morpheme it names). One that changed only what is
  // beside (a link accepted) has nothing in the document to judge.
  _untouched(unsent, now) {
    if (!unsent.base) return false;
    const { footprint } = this._summary(unsent);
    // Both read against the base the edit was made on, which this replaces.
    this._created(unsent);
    if (unsent.beside) {
      unsent.writesDocument ??=
        footprint !== null || changesEntities(unsent.origin ?? unsent.base, unsent.made);
    }
    const judged = !unsent.beside || unsent.writesDocument;
    if (judged && !this._resendable(unsent, footprint, now)) {
      // Refused, with the subclass's words when its rule finds what changed
      // beside as well (the morpheme a link names, removed).
      if (unsent.beside) this._besideUntouched(unsent, now);
      return false;
    }
    if (unsent.beside && !this._besideUntouched(unsent, now)) return false;
    unsent.origin ??= unsent.base;
    unsent.base = now;
    return true;
  }

  // Whether nothing that changed between `unsent.base` and `now` touches
  // `footprint`, what `unsent` writes: by layer, or by entity when it was
  // opted in (rebase.js `resendable`). A subclass that knows what its rows
  // mean may judge its own rows by a rule of its own and leave the rest to
  // this one (plaid-umr: a UMR edit and a change to another sentence's
  // graph). `unsent.origin ?? unsent.base` and `unsent.made` are the
  // document the edit was made on and the one it made.
  _resendable(unsent, footprint, now) {
    return resendable(footprint, unsent.base, now, { byEntity: unsent.byEntity });
  }

  // The version the server checks this document's writes against, or null
  // when its writes go unchecked (not in strict mode, or no version known).
  _checkedVersion() {
    const client = this._client;
    if (!client || client.strictModeDocumentId !== this.id) return null;
    return client.documentVersions?.[this.id] ?? null;
  }

  // The client learns the document's version from every answer that names it,
  // a read the screen never showed (an export's) among them. What it learned
  // so says nothing of what the person has seen, so each queued write claims
  // the version on screen, and one made on a page that is behind is refused
  // rather than laid over what someone else wrote (H-TWO).
  _claimShown() {
    if (this._checkedVersion() != null && this._shownVersion != null) {
      this._claimVersion(this._shownVersion);
    }
  }

  _claimVersion(version) {
    const client = this._client;
    client.documentVersions = { ...client.documentVersions, [this.id]: version };
  }

  // Whether `updated`, just read, holds what someone else wrote since the
  // document on screen was read, so the edits still waiting were made on a
  // page that did not show it. `own` is how many of the versions since are
  // this page's own writes. False when the server checks no version.
  _wroteElsewhere(updated, own = 0) {
    if (this._checkedVersion() == null || this._shownVersion == null) return false;
    return updated?.version != null && updated.version !== this._shownVersion + own;
  }

  // From inside a send: a write the server takes whatever the document's
  // version (a text edit, checked against the text's digest, and a
  // recording's upload and delete). Its answer carries a version that may
  // take in what someone else wrote since the page was read. Answers
  // `{ answer, behind }`. `behind` says that happened: the caller reads the
  // document (`_reloadInSend`) before it writes anything more, and until then
  // the page claims no more than its own write. That one version is the page's
  // own from here on, so a later step of the same save refused is not taken
  // for a change someone else made (`_wroteElsewhere`).
  async _sendUnchecked(write) {
    const before = this._checkedVersion();
    const answer = await write();
    const after = this._checkedVersion();
    const behind = before != null && after > before + 1;
    if (behind) this._claimVersion(before + 1);
    if (before != null && after > before) this._shownVersion = before + 1;
    return { answer, behind };
  }

  // What a patch producer is handed beside the clone of `_raw` (a fresh layer
  // info for the clone, a mutable copy of whatever else the subclass keeps
  // beside the document), and what the subclass keeps from it once the patch
  // is in.
  _patchContext(next) {
    void next;
    return [];
  }
  _afterPatch(next, context) {
    void next;
    void context;
  }
  // Whether a patch changed what the subclass keeps beside the document,
  // handed the context `_patchContext` made for it, before `_afterPatch`
  // takes it in. An edit that did is sent again by itself after a refusal
  // only when `_besideUntouched` passes it.
  _changesBeside(context) {
    void context;
    return false;
  }

  // What the subclass keeps beside the document now, as a value no later
  // patch changes (each patch puts a new one in its place): what an edit
  // that changed it is judged by after a refusal (`_besideUntouched`). Null
  // for a subclass that keeps nothing beside.
  _besideState() {
    return null;
  }

  // Whether nothing that changed elsewhere touches what `unsent` changed
  // beside the document, so it may go again on `now`. Asked after
  // `_adoptReload` has read what is kept beside again, so `_besideState()`
  // is what is there now, with the edits ahead of `unsent` shown on it.
  // `unsent.besideBase` and `unsent.besideMade` are what was kept beside
  // before the edit and after it, `unsent.besideChecked` what it was last
  // checked against, which a subclass that passes it moves on to
  // `_besideState()`. A refusal with words of its own goes in
  // `unsent.refusal`. False, never sent again, unless a subclass knows
  // better.
  _besideUntouched(unsent, now) {
    void unsent;
    void now;
    return false;
  }

  // Apply an optimistic local-state patch. The producer receives a deep clone
  // of `_raw` plus the subclass's context for that clone, mutates in place, and
  // the result replaces `_raw`, with every part the producer left as it was
  // the very object it was before (`_patched`). Emits, so every `_raw` swap
  // goes hand in hand with a version bump and a notify, which is the
  // invariant every derived value relies on.
  _applyRawPatch(producer) {
    const base = this._raw;
    const besideBase = this._patches.length === 0 ? this._besideState() : null;
    const seen = { beside: false };
    this._raw = this._patched(this._raw, producer, seen);
    this._dataVersion++;
    this._emit();
    if (this._patches.length === 0) {
      this._patchBase = base;
      this._patchBesideBase = besideBase;
      queueMicrotask(() => {
        this._patches = [];
        this._patchBase = null;
        this._patchesBeside = false;
        this._patchBesideBase = null;
      });
    }
    this._patches.push(producer);
    if (seen.beside) this._patchesBeside = true;
  }

  // `raw` with `producer` applied to a clone of it. `seen.beside` says
  // whether it changed what the subclass keeps beside the document.
  //
  // The clone is made as the producer reads it (rawCopy.js `draftOf`), so a
  // patch costs what it reads rather than the whole document, and every part
  // of the result that reads as it did in `raw` is `raw`'s own object: a row
  // the patch did not touch is the same object before and after it, and
  // what is derived from the document can keep what it worked out for that
  // row. The result reads exactly as a whole clone patched the same way.
  _patched(raw, producer, seen = null) {
    const { draft: next, finish } = draftOf(raw);
    const context = this._patchContext(next);
    producer(next, ...context);
    if (seen) seen.beside = this._changesBeside(context);
    this._afterPatch(next, context);
    return finish();
  }

  // Put `updated`, just read from the server, on screen with the edits still
  // waiting to be sent shown on top of it, each as it was shown when it was
  // made. A patch that no longer applies (it named something the refetch
  // does not hold) is left out: its send is refused in turn, or the refetch
  // once the queue has drained shows what landed.
  //
  // With `recheck`, each edit that carries a `recheck` is asked it first, on
  // what was read with the edits ahead of it shown, and one that fails it is
  // refused unsent, like a conflict, and not shown.
  //
  // With `keep` (after a conflict), each is kept waiting only when nothing
  // that changed between the document it was checked against and what was
  // read, with the edits ahead of it shown, touches it (`_untouched`). The
  // edits ahead of it are what it was made on, so the second of two values
  // typed into one cell is not taken for a change made elsewhere. The rest
  // are refused like a conflict when their turn comes, without being sent.
  _showUnsent(updated, { recheck = false, keep = false } = {}) {
    let raw = updated;
    for (const u of this._unsent) {
      if (keep && !this._untouched(u, raw)) {
        u.stale = true;
        // Its own reason for the refusal, when it has one.
        this._recheck(u, raw);
        continue;
      }
      if (recheck && !this._recheck(u, raw)) {
        u.stale = true;
        continue;
      }
      for (const producer of u.patches) {
        try {
          raw = this._patched(raw, producer);
        } catch (err) {
          console.error('An edit waiting to be sent could not be shown again:', err);
        }
      }
    }
    if (recheck || keep) this._unsent = this._unsent.filter((u) => !u.stale);
    this._swapRaw(raw);
  }

  // Put the server's ids in place of the pending ones an edit showed
  // (pendingIds.js), given as a map of pending id to server id. A pending id
  // the server gave no id for keeps its row as shown: a later reload puts the
  // server's state on screen, where an undefined id would break every lookup
  // until then.
  _settle(ids) {
    const known = new Map([...ids].filter(([, server]) => server));
    if (known.size === 0) return;
    recordSettled(known);
    // A row made under the id this page minted (every create that sends
    // one) reads the same settled, so only the others are looked for in the
    // document, which a walk of it would otherwise copy whole.
    const swapped = new Map([...known].filter(([pending, server]) => pending !== server));
    // Every row was made under the id it was shown with: the document reads
    // as it did, so it is not patched and nothing derived from it is worked
    // out again.
    if (swapped.size === 0) return;
    this._applyRawPatch((next, ...context) => {
      settleIds(next, swapped);
      this._settleBeside(context, swapped);
    });
  }

  // What the subclass keeps beside the document and has to settle with it,
  // handed the context `_patchContext` made for this patch (plaid-igt's
  // vocabularies, whose links name tokens).
  _settleBeside(context, ids) {
    void context;
    void ids;
  }

  // Resolves once every edit queued so far has been sent. For an action with
  // an operation of its own (a service run): the client holds one open
  // operation, and each queued edit holds one while it saves, so an operation
  // opened before they land would join the edit's. Never call it from inside
  // a send, which the queue is waiting on.
  whenSaved() {
    return this._writes.whenIdle();
  }

  // Re-read this document IN PLACE, keeping its identity. `atAsOf` returns a
  // NEW instance, which is right for time travel (the snapshot really is a
  // different document) and wrong for a refresh: an editor keyed on the
  // document's identity would be destroyed and rebuilt, and the reader would
  // lose their scroll position, the focused cell and any open popover. This
  // emits instead, which the editor repaints from. Use it whenever the
  // document the user is looking at has simply changed underneath them.
  async reload() {
    return this._reload();
  }

  // Re-fetch the raw document from the server, at this document's own
  // snapshot, and put it on screen in place of whatever was there.
  //
  // What the fetch cannot hold is an edit the server has not had yet, and the
  // screen must never show one thing while the server gets another. Which
  // refetch keeps that depends on where it is made, and the caller says so by
  // which of these it calls, never by what else happens to be running:
  //
  // - `_reload` (and `reload`), from OUTSIDE the write queue: a service run, a
  //   restore, reconcile, the assistant. It waits for the queue to
  //   drain, and fetches again when an edit was made while the fetch was on
  //   the wire, so every edit lands on the server and stays on screen. Never
  //   call it from inside a send, which the queue is waiting on.
  // - `_reloadInSend`, from inside a send that needs the server's state to go
  //   on (an upload, a baseline edit, a re-analyze between its phases), and
  //   `_reloadLanded`, the same after the send's write has landed.
  // - `_reloadAfterFailure` and `_reloadDrained`, the queue's own.
  async _reload() {
    if (!this._client || !this.id) return;
    const writes = this._writes;
    for (;;) {
      await writes.whenIdle();
      const seen = this._dataVersion;
      const pushes = writes.pushes;
      const edited = () => this._dataVersion !== seen || writes.pushes !== pushes;
      const updated = await this._fetch();
      if (edited()) continue;
      await this._adoptReload(updated);
      if (edited()) continue;
      this._swapRaw(updated);
      return;
    }
  }

  // From inside a send. The edits queued behind it are not on the server yet,
  // so they are shown again on top of what the refetch read, and a refetch
  // once the queue has drained puts the screen in step with the server.
  // Answers the document as read: the screen may show more on top of it.
  //
  // When it reads what someone else wrote, the edits queued behind were made
  // before that was on screen, so they are judged as after a conflict.
  async _reloadInSend() {
    if (!this._client || !this.id) return null;
    const held = this._checkedVersion();
    const updated = await this._fetch();
    await this._adoptReload(updated);
    const elsewhere = held != null && updated?.version != null && updated.version !== held;
    this._showUnsent(updated, { recheck: elsewhere, keep: elsewhere });
    if (this._queuedBehind()) this._reloadOnceDrained();
    return updated;
  }

  // `_reloadInSend` once what the send wrote is stored. A read that fails then
  // is no failure of the write: the document is read again once the queue has
  // drained, and until it is the page claims the version it knows, so an edit
  // made over someone else's work is still refused. Answers whether the
  // document was read: a step that goes by what is stored now stops when it
  // was not.
  async _reloadLanded() {
    try {
      await this._reloadInSend();
      return true;
    } catch (err) {
      console.error('Reading the document after a landed write failed:', err);
      this._reloadOnceDrained();
      return false;
    }
  }

  // From inside a send: whether edits are queued behind the one being sent.
  _queuedBehind() {
    return this._writes.queued > 1;
  }

  // From inside a send: read the document once the queue has drained, as
  // `_reloadDrained` does, when what the send heard back cannot be shown as
  // it stands (a replayed answer, a reshape the patch cannot follow).
  _reloadOnceDrained() {
    this._writes.reloadWhenDrained = true;
  }

  // After a refused send. The refetch takes the refused edit off the screen.
  // The edits queued behind it (an edit made while this fetch was on the wire
  // included) stay on screen and are still sent, and `_reloadDrained` shows
  // what landed once they have. A failure throws, and the queue tries again.
  //
  // After a conflict (409) in strict mode, those edits were planned on the
  // same out-of-date document. Sent now, they would carry the version this
  // fetch has just learned, get past the check that refused the first, and
  // could make a second value where someone else has made one. Each one that
  // what changed touches (rebase.js) is refused as well, without being sent,
  // and taken off the screen with it. The others go in turn. The same after
  // any other refusal when what was read holds what someone else wrote: with
  // nobody else writing, every edit behind the refused one is sent.
  async _reloadAfterFailure(conflict = false) {
    if (!this._client || !this.id) return;
    const updated = await this._fetch();
    await this._adoptReload(updated);
    const elsewhere = conflict || this._wroteElsewhere(updated);
    if (elsewhere && this._client.strictModeDocumentId === this.id) {
      // Only those that what changed elsewhere touches (rebase.js). The rest
      // are shown again and sent in turn, each checked on its own.
      this._showUnsent(updated, { recheck: true, keep: true });
      return;
    }
    this._showUnsent(updated);
  }

  // The last send has landed and one before it asked for the server's view.
  // An edit made while this fetch was on the wire is queued behind it, so the
  // fetch is not put on screen: that edit's own send refetches once it lands.
  async _reloadDrained() {
    if (!this._client || !this.id) return;
    const writes = this._writes;
    writes.reloadWhenDrained = false;
    const seen = this._dataVersion;
    const updated = await this._fetch();
    const edited = () => this._dataVersion !== seen || writes.queued > 1;
    if (!edited()) await this._adoptReload(updated);
    if (edited()) {
      writes.reloadWhenDrained = true;
      return;
    }
    this._swapRaw(updated);
  }

  // Every read of the document goes through here, and settles the rows it
  // holds that an edit made and was refused for. A read that finds the
  // document deleted says so (`_documentGone`) and still throws, so the
  // caller's own failure path runs.
  async _fetch() {
    let raw;
    try {
      raw = await this._client.documents.get(this.id, true, this._asOf || undefined);
    } catch (err) {
      if (!this._asOf && isDocumentGone(err)) this._documentGone();
      throw err;
    }
    this._settleFound(raw);
    return raw;
  }

  // The document was deleted while it was open (H36-SETTINGS-LIVE-2). Said
  // once, and from then on the page is read-only for everyone: the project
  // kept is marked so (permissions.js `asDeletedDocument`), and every edit is
  // refused unsent. What the screen shows stays, so what was
  // typed can be copied.
  _documentGone() {
    if (this._deleted) return;
    this._deleted = true;
    // The refusal that found it out said only that something was changed or
    // removed. The notice says what.
    this._dropError();
    if (!this._takeProject(this._project)) this._emit();
    if (this.onError) this.onError(t(DELETED), null, t('Read-only'));
  }

  // A row an edit made under the id this page minted, and that the edit was
  // then refused for, is on the server after all when a read holds it (the
  // create landed with its answer lost). It is made, not refused: an edit
  // that names it is sent.
  _settleFound(raw) {
    const watched = [...this._refusedIds];
    if (watched.length === 0) return;
    const text = JSON.stringify(raw);
    const found = watched.filter((id) => text.includes(id));
    for (const id of found) this._refusedIds.delete(id);
    recordSettled(found.map((id) => [id, id]));
  }

  // A read of the document goes on screen with every part of it that reads
  // as it did being the object the page had (`keepUnchanged`), as after a
  // patch, so what is worked out from a row (a derived sentence, a memoized
  // row on screen) is kept for every row a change made elsewhere did not
  // reach. About 3 ms for a document of 12,000 tokens.
  _swapRaw(updated) {
    this._raw = this._raw ? keepUnchanged(updated, this._raw) : updated;
    this._shownVersion = updated?.version ?? null;
    this._dataVersion++;
    this._emit();
  }

  // Whatever the subclass keeps beside the document and has to refresh with
  // it (plaid-igt's vocabularies). Runs before the raw swap and the emit.
  async _adoptReload(updated) {
    void updated;
  }

  // This document at `asOf`, as a NEW instance: a snapshot really is a
  // different document (see useHistoryView), where `reload` is this one
  // refreshed. `this` is left untouched, so the caller keeps rendering it
  // until it swaps.
  async atAsOf(asOf) {
    const raw = await this._client.documents.get(this.id, true, asOf || undefined);
    const next = this._snapshot(raw, asOf);
    // The error handler is the screen's, not this instance's: carry it.
    next.onError = this.onError;
    return next;
  }

  // Build the instance `atAsOf` returns, from a raw document read at `asOf`:
  // one of the subclass's own kind, made as this one was, with what the
  // subclass keeps beside the raw document (`_own`).
  _snapshot(raw, asOf) {
    return new this.constructor({
      raw,
      client: this._client,
      projectId: this._projectId,
      project: this._project,
      user: this._user,
      asOf,
      ...this._own(),
    });
  }

  // What a subclass's constructor takes beyond the shared arguments, as this
  // document holds it, for `_snapshot`.
  _own() {
    return {};
  }

  // ----- who is writing (provenance) -----
  // Whose work is reviewed is the project's call, under the cross-app
  // `plaid.review` config (isReviewed). A reviewed person is a CONTRIBUTOR,
  // whose creates and edits are stamped contributed until a verifier confirms
  // them. Everyone else, and a document with no user (scripts, imports,
  // tests), is a VERIFIER, whose edits and confirmations settle machine or
  // contributed material. The policy is plaid-client's writerPolicy, and every
  // human write of a subclass reads it.

  /** The contributor's user id, or null when the writer is a verifier. */
  get contributorId() {
    const user = this._user;
    if (!user?.id || !this._project) return null;
    return isReviewed(this._project, user.id, { isAdmin: !!user.isAdmin }) ? user.id : null;
  }

  /** Below this provProb an unreviewed machine value is marked doubtful (`plaid.confidence`). */
  get confidenceThreshold() {
    return readConfidenceThreshold(this._project?.config);
  }

  /** The writer's policy (plaid-client's writerPolicy) for the current user. */
  get writer() {
    const id = this.contributorId;
    if (!this._writer || this._writer.contributorId !== id) this._writer = writerPolicy(id);
    return this._writer;
  }

  // ----- the check on open -----

  // What the document's contract finds wrong in it, read when it opens
  // (useValidateOnOpen reports it): `{ findings }`, with `error` when the
  // check itself failed. It writes nothing (R3, 2026-10-24): what another app
  // left is read right by the app's readers, and the next real edit stores
  // it. A subclass with a contract to check overrides this. igt and ud check
  // this way. plaid-umr repairs instead (`reconcileOnOpen` below), the one
  // recorded exception to an open writing nothing (R3b, 2026-10-24).
  validateOnOpen() {
    return { findings: [] };
  }

  // ----- reconcile on open (plaid-umr) -----

  // Heal what another app may have left in the shared substrate, once, when
  // the document opens (useReconcileOnOpen holds the editor behind a gate while
  // it runs). The repair is the subclass's `_reconcile`, which resolves to a
  // tally carrying `findings` (what it could not heal), and `error` or
  // `interrupted` for a repair that failed partway. A repair whose writes all
  // landed and whose refetch (or check) after them failed carries
  // `refreshError` in their place: it is whole, so it keeps the label that
  // names it, and only the screen is behind. Every heal write folds
  // under ONE audit entry, relabelled by `describeReconcile` to name the
  // repair that ran. A subclass may put that label on before its first write
  // (UMR does, so a batch sent as several requests carries it from the
  // first). A pass that failed partway ends as RECONCILE_INTERRUPTED_LABEL
  // whatever it started with, since it may have written only part of what a
  // fuller label would claim. A pass that wrote nothing creates no group.
  // Deliberately not a queued write: a failed heal must not reload and revert
  // the freshly loaded document. The operation is of kind `repair`, so a
  // reader of the audit log can tell these writes from a person's.
  //
  // Concurrent callers (StrictMode's double invoke, a quick tab switch) share
  // ONE in-flight pass and its result, so the second caller reports the same
  // findings as the first.
  //
  // `timeout` is how long each of the repair's batches may wait for its
  // answer (`_repairBatched`), for the repair's own requests alone.
  async reconcileOnOpen({ timeout } = {}) {
    if (this._reconcilePromise) return this._reconcilePromise;
    this._repairTimeout = timeout;
    this._reconcilePromise = this._client
      .withOperation(
        RECONCILE_LABEL,
        async (setMessage) => {
          let result = await this._reconcile();
          // Refused because the document moved on, as when another page
          // opening it at the same time repaired it first: read it again and
          // repair once more, so this page shows the document as repaired.
          if (statusOf(result.error) === 409) {
            const reread = await this._reload().then(
              () => true,
              () => false,
            );
            if (reread) result = await this._reconcile();
          }
          if (result.error || result.interrupted) {
            setMessage(RECONCILE_INTERRUPTED_LABEL);
          } else {
            const refined = this.describeReconcile(result);
            if (refined) setMessage(refined);
          }
          return result;
        },
        { kind: 'repair' },
      )
      .finally(() => {
        this._reconcilePromise = null;
      });
    return this._reconcilePromise;
  }

  // The repair itself: what this document's invariants are and how to heal
  // them. Resolves to the tally `reconcileOnOpen` describes. Its writes go
  // through `_repairBatched`.
  async _reconcile() {
    return { findings: [] };
  }

  // A batch of the repair's, which waits for its answer as long as the
  // repair was given (`reconcileOnOpen`'s `timeout`), else as the client's do.
  _repairBatched(fn) {
    return this._repairTimeout === undefined
      ? this._client.batched(fn)
      : this._client.batched(fn, { timeout: this._repairTimeout });
  }

  // One line naming what a repair changed, or null when it wrote nothing. The
  // audit entry's label, and the console's record of the pass.
  describeReconcile(result) {
    void result;
    return null;
  }
}
