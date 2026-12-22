// One person's grammar notes in one project, as the tab shows them: read from
// the store, changed on screen at once, and written a moment later, the changes
// of that moment together. A write whose answer was lost goes again until it is
// answered.
//
// The book outlives the tab, so a note changed just before leaving is written,
// and coming back shows it rather than what the server held a moment before.

import { humanizeError, isUnknownOutcome } from '@ui/lib/errors.js';
import { notifyError } from '@ui/lib/notify.js';
import { WriteQueue } from '@ui/domain/WriteQueue.js';
import { t } from '@ui/lib/i18n.js';
import { addFile, newNote, removeFile } from './noteModel.js';
import { notesStore } from './notesStore.js';

const WRITE_AFTER_MS = 600;

export class NoteBook {
  constructor(store) {
    this._store = store;
    // Map from id to note, null until the first read.
    this._notes = null;
    this._writes = new WriteQueue();
    this._writes.subscribe(() => this._changed());
    // Notes changed and not yet written, and those a write was refused for.
    this._unsaved = new Map();
    this._refused = new Set();
    this._timer = null;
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
    return this._timer !== null || this._writes.isSaving;
  }
  get isOffline() {
    return this._writes.isOffline;
  }
  get holdsUnsaved() {
    return this._refused.size > 0;
  }

  _changed() {
    this._version += 1;
    this._listeners.forEach((fn) => fn());
  }

  /** The notes, or null before the first read. */
  get notes() {
    return this._notes && [...this._notes.values()];
  }
  note(id) {
    return this._notes?.get(id) ?? null;
  }

  /** Read every note. One changed here and not yet written stays as it is. */
  async load() {
    for (;;) {
      this.flush();
      await this._writes.whenIdle();
      const seen = this._edits;
      const read = await this._store.list();
      if (this._edits !== seen) continue;
      this._notes = new Map(read.map((n) => [n.id, n]));
      for (const [id, note] of this._unsaved) this._notes.set(id, note);
      this._changed();
      return;
    }
  }

  _put(note) {
    this._edits += 1;
    this._notes = new Map(this._notes).set(note.id, note);
    this._unsaved.set(note.id, note);
    // From the first change, so that typing without a pause is written too.
    this._timer ??= setTimeout(() => this.flush(), WRITE_AFTER_MS);
    this._changed();
  }

  create() {
    const note = newNote();
    this._put(note);
    return note.id;
  }

  /** Change a note: `fn(note)` answers the new one. */
  change(id, fn) {
    const note = this.note(id);
    const next = note && fn(note);
    if (next && next !== note) this._put(next);
  }

  /** Write what waits, now. */
  flush() {
    if (this._timer === null) return;
    clearTimeout(this._timer);
    this._timer = null;
    for (const id of this._unsaved.keys()) {
      this._writes.push(
        async () => {
          // The note as it stands when its turn comes.
          const note = this._unsaved.get(id);
          if (!note) return;
          await this._store.save(note);
          this._refused.delete(id);
          if (this._unsaved.get(id) === note) this._unsaved.delete(id);
        },
        {
          shown: false,
          resendWhenBack: isUnknownOutcome,
          refused: (err) => {
            // The text stays on screen, and the next change writes it again.
            this._refused.add(id);
            notifyError(humanizeError(err, t('Failed to save the note.')));
          },
        },
      );
    }
    this._changed();
  }

  /** Keep a file with a note: its text first, then its place in the note. */
  async attach(id, { parts, ...file }) {
    await this._store.saveFile(id, { id: file.id, parts });
    if (this.note(id)) this.change(id, (n) => addFile(n, { ...file, chunks: parts.length }));
    else await this._store.removeFile(id, file.id);
  }

  /** Take a file from a note: its place in the note first, then its text. */
  detach(id, fileId) {
    this.change(id, (n) => removeFile(n, fileId));
    this.flush();
    this._writes.push(() => this._store.removeFile(id, fileId), {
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
    this._refused.delete(id);
    this._notes = new Map(this._notes);
    this._notes.delete(id);
    this._writes.push(() => this._store.remove(id), {
      resendWhenBack: isUnknownOutcome,
      refused: (err) => notifyError(humanizeError(err, t('Failed to delete the note.'))),
      resync: async () => {
        this._notes = new Map((await this._store.list()).map((n) => [n.id, n]));
        for (const [other, held] of this._unsaved) this._notes.set(other, held);
        this._changed();
      },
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
