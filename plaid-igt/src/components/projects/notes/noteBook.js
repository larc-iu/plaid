// One person's grammar notes in one project, as the tab shows them: read from
// the store, changed on screen at once, and written a moment later, the changes
// of that moment together. A write whose answer was lost goes again until it is
// answered.
//
// A refused write leaves the note on screen and marked as not saved
// (`problemOf`) until a later one lands: the next change sends it again, and so
// does `retry`. Leaving the page asks meanwhile, whichever screen is open.
//
// A write names the version of the note it was made from. When the note was
// changed or deleted elsewhere meanwhile (another tab, another computer), it is
// refused, and nothing more of this tab's note is sent (`stale`). The person's
// words stay on screen until they `reload`. The two are never put together.
//
// The book outlives the tab, so a note changed just before leaving is written,
// and coming back shows it rather than what the server held a moment before.

import { humanizeError, isUnknownOutcome, statusOf } from '@ui/lib/errors.js';
import { notifyError } from '@ui/lib/notify.js';
import { WriteQueue } from '@ui/domain/WriteQueue.js';
import { msg, t } from '@ui/lib/i18n.js';
import { outOfDate } from '@/domain/planRefusal';
import { message } from '../../../../../plaid-convert/src/messages.js';
import { addFile, newNote, removeFile } from './noteModel.js';
import { notesStore } from './notesStore.js';

const WRITE_AFTER_MS = 600;

const refusalOf = (err) => {
  switch (statusOf(err)) {
    case 409:
      return t(
        'This note was changed or deleted in another tab or browser. Reloading loses the changes made here.',
      );
    case 413:
      return t('This note is too large to save. Move some claims to another note.');
    default:
      return humanizeError(err, t('Failed to save the note.'));
  }
};

export class NoteBook {
  constructor(store) {
    this._store = store;
    // Map from id to note, null until the first read.
    this._notes = null;
    this._queue = new WriteQueue();
    this._queue.subscribe(() => this._changed());
    // The version of each note the server holds, as far as this book knows:
    // { version, from }, `from` the one last read from it, not written here.
    this._stored = new Map();
    // Files taken from a note that is not written without them yet.
    this._detached = new Map();
    // Notes changed and not yet written, those of them the timer is for, and
    // why a write was refused, { message, stale }.
    this._unsaved = new Map();
    this._due = new Set();
    this._refused = new Map();
    this._timer = null;
    // How many files are being sent.
    this._attaching = 0;
    this._edits = 0;
    this._version = 0;
    this._listeners = new Set();
  }

  // The shape useSavingGuard and SaveStatus watch.
  subscribe = (fn) => {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  };
  getSnapshot = () => this._version;
  get isSaving() {
    return this._timer !== null || this._queue.isSaving || this._attaching > 0;
  }
  get isOffline() {
    return this._queue.isOffline;
  }
  get holdsUnsaved() {
    return this._refused.size > 0;
  }

  /** A number that changes when a note is replaced on screen by what another
   * tab wrote, and not when this one writes. */
  openedAt(id) {
    return this._stored.get(id)?.from ?? 0;
  }

  /** Why a note is not saved, { message, stale }, or null. */
  problemOf(id) {
    return this._refused.get(id) ?? null;
  }
  _askToLeave = (e) => {
    e.preventDefault();
    e.returnValue = '';
  };
  _setProblem(id, problem) {
    if (problem) this._refused.set(id, problem);
    else this._refused.delete(id);
    if (this.holdsUnsaved) window.addEventListener('beforeunload', this._askToLeave);
    else window.removeEventListener('beforeunload', this._askToLeave);
  }

  _changed() {
    this._version += 1;
    this._listeners.forEach((fn) => fn());
  }

  /** The notes, or null before the first read. A new one with nothing in it is
   * not among them. */
  get notes() {
    return this._notes && [...this._notes.values()].filter((n) => !this._isBlank(n.id));
  }
  _isBlank(id) {
    return !this._stored.has(id) && !this._unsaved.has(id);
  }
  note(id) {
    return this._notes?.get(id) ?? null;
  }

  /** Read every note. One changed here and not yet written stays as it is. */
  async load() {
    for (;;) {
      this.flush();
      await this._queue.whenIdle();
      const seen = this._edits;
      const read = await this._store.list();
      if (this._edits !== seen) continue;
      this._show(read);
      return;
    }
  }

  _show(read) {
    const blank = [...(this._notes ?? [])].filter(([id]) => this._isBlank(id));
    this._notes = new Map([...blank, ...read.map(({ note }) => [note.id, note])]);
    for (const { note, version } of read) {
      // One not written yet keeps the version it was made from, too.
      if (!this._unsaved.has(note.id)) this._readAt(note.id, version);
    }
    for (const [id, note] of this._unsaved) this._notes.set(id, note);
    this._changed();
  }
  _readAt(id, version) {
    if (this._stored.get(id)?.version !== version) this._stored.set(id, { version, from: version });
  }

  /** Give up what is not saved of a note and show it as the server has it. */
  async reload(id) {
    const held = this.note(id);
    const read = await this._store.read(id);
    this._edits += 1;
    this._unsaved.delete(id);
    this._detached.delete(id);
    this._setProblem(id, null);
    this._notes = new Map(this._notes);
    if (read) {
      this._notes.set(id, read.note);
      this._readAt(id, read.version);
    } else {
      this._notes.delete(id);
    }
    // The text of a file added here to the note given up.
    for (const file of held?.files ?? []) {
      if (!read?.note.files.some((f) => f.id === file.id)) this._removeFile(id, file.id);
    }
    this._changed();
  }

  _put(note) {
    this._edits += 1;
    this._notes = new Map(this._notes).set(note.id, note);
    this._unsaved.set(note.id, note);
    if (!this.problemOf(note.id)?.stale) {
      this._due.add(note.id);
      // From the first change, so that typing without a pause is written too.
      this._timer ??= setTimeout(() => this.flush(), WRITE_AFTER_MS);
    }
    this._changed();
  }

  /** A new note, written from its first change on. */
  create() {
    const note = newNote();
    this._edits += 1;
    this._notes = new Map(this._notes).set(note.id, note);
    this._changed();
    return note.id;
  }

  /** Change a note: `fn(note)` answers the new one. */
  change(id, fn) {
    const note = this.note(id);
    const next = note && fn(note);
    if (next && next !== note) this._put(next);
  }

  /** Change a note as the server has it now and store it: `fn(note)` answers the
   * new one, or throws to change nothing. Resolves once it is stored, and shows
   * it only then, so that nothing of one refused is left in the note to be
   * written later. What is typed meanwhile keeps its place, `fn` made on it.
   * With `create`, a note that is not there is made: `fn` gets an empty one. */
  async writeNow(id, fn, { create = false } = {}) {
    await this.load();
    let from = null;
    let next = null;
    let failure = null;
    const attempt = (note) => {
      try {
        return fn(note);
      } catch (err) {
        failure = err;
        return null;
      }
    };
    await this._queue.push(
      async () => {
        // The same note when it goes again: the store knows its own write by it.
        if (!next) {
          from = this.note(id) ?? (create ? { ...newNote(), id } : null);
          const problem = this.problemOf(id);
          const reason = from ? null : message(msg('The note no longer exists.'));
          if (problem) failure = new Error(problem.message);
          else if (reason) failure = outOfDate(reason);
          else next = attempt(from);
        }
        if (!next || next === from) return;
        this._edits += 1;
        const version = await this._store.save(next, this._stored.get(id)?.version ?? 0);
        this._stored.set(id, { version, from: this.openedAt(id) });
        const now = this.note(id) ?? (create ? from : null);
        if (!now) return;
        if (this._unsaved.has(id)) {
          const both = now === from ? next : attempt(now);
          if (both) this._put(both);
        } else {
          this._edits += 1;
          this._notes = new Map(this._notes).set(id, now === from ? next : (attempt(now) ?? now));
          this._changed();
        }
      },
      {
        shown: false,
        resendWhenBack: isUnknownOutcome,
        refused: (err) => {
          failure = statusOf(err) ? new Error(refusalOf(err)) : err;
        },
      },
    );
    if (failure) throw failure;
  }

  /** Write what waits, now. */
  flush() {
    clearTimeout(this._timer);
    this._timer = null;
    if (!this._due.size) return;
    for (const id of this._due) this._write(id);
    this._due.clear();
    this._changed();
  }

  /** Write the refused notes again. */
  retry() {
    for (const [id, { stale }] of this._refused) if (!stale) this._due.add(id);
    this.flush();
  }

  _write(id) {
    let note = null;
    this._queue.push(
      async () => {
        // The note as it stands when its turn comes, and the same one when it
        // goes again: the store knows its own write by that.
        note ??= this._unsaved.get(id);
        if (!note || !this._unsaved.has(id) || this.problemOf(id)?.stale) return;
        // A list read before this lands is read again (`load`).
        this._edits += 1;
        const version = await this._store.save(note, this._stored.get(id)?.version ?? 0);
        this._stored.set(id, { version, from: this.openedAt(id) });
        this._setProblem(id, null);
        if (this._unsaved.get(id) === note) this._unsaved.delete(id);
        const detached = this._detached.get(id) ?? [];
        const named = (fileId) => note.files.some((f) => f.id === fileId);
        this._detached.set(id, detached.filter(named));
        for (const fileId of detached) if (!named(fileId)) this._removeFile(id, fileId);
      },
      {
        shown: false,
        resendWhenBack: isUnknownOutcome,
        refused: (err) => {
          if (!this._unsaved.has(id)) return;
          const stale = statusOf(err) === 409;
          const message = refusalOf(err);
          // Said once, and shown on the note from then on.
          const told = this.problemOf(id);
          if (!told || told.stale !== stale) notifyError(message);
          this._setProblem(id, { stale, message });
        },
      },
    );
  }

  /** Keep a file with a note: its text first, then its place in the note. */
  async attach(id, { parts, ...file }) {
    this._attaching += 1;
    this._changed();
    try {
      await this._store.saveFile(id, { id: file.id, parts });
      if (this.note(id)) this.change(id, (n) => addFile(n, { ...file, chunks: parts.length }));
      else await this._store.removeFile(id, file.id);
    } finally {
      this._attaching -= 1;
      this._changed();
    }
  }

  /** The text of a file of a note. */
  readFile(id, file) {
    return this._store.readFile(id, file);
  }

  /** Take a file from a note. Its text goes once the note is written without
   * it, so that no note is left naming a file with no text. */
  detach(id, fileId) {
    this._detached.set(id, [...(this._detached.get(id) ?? []), fileId]);
    this.change(id, (n) => removeFile(n, fileId));
    this.flush();
  }
  _removeFile(id, fileId) {
    this._queue.push(() => this._store.removeFile(id, fileId), {
      shown: false,
      resendWhenBack: isUnknownOutcome,
      refused: (err) => notifyError(humanizeError(err, t('Failed to delete the file.'))),
    });
  }

  remove(id) {
    const note = this.note(id);
    if (!note) return;
    this.flush();
    this._edits += 1;
    this._unsaved.delete(id);
    this._setProblem(id, null);
    this._notes = new Map(this._notes);
    this._notes.delete(id);
    this._queue.push(() => this._store.remove(id), {
      resendWhenBack: isUnknownOutcome,
      refused: (err) => notifyError(humanizeError(err, t('Failed to delete the note.'))),
      resync: async () => this._show(await this._store.list()),
    });
    this._changed();
  }
}

const books = new WeakMap(); // client -> Map from "user project" to its book

/** The book of `userId`'s notes in a project, the same one every time. */
export const noteBookFor = (client, userId, projectId) => {
  if (!books.has(client)) books.set(client, new Map());
  const mine = books.get(client);
  const key = `${userId} ${projectId}`;
  if (!mine.has(key)) mine.set(key, new NoteBook(notesStore(client, userId, projectId)));
  return mine.get(key);
};
