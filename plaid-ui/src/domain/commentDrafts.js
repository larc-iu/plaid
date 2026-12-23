// What is typed into a CommentStore's threads and not yet posted or saved: a
// new comment by the entity it is about, an edit by its comment, and one on its
// way to the server until it is answered. Kept on the
// store and not in the box, so closing a thread keeps it and opening the
// thread again finds it. Apart from the store's own subscribers, which draw a
// whole document's badges and have no use for a keystroke.

const EDIT = 'edit:';

/** The key an edit of a comment is kept under. */
export const editKey = (commentId) => EDIT + commentId;

export class CommentDrafts {
  constructor() {
    this._kept = new Map(); // key -> { text, unsaved }
    this._listeners = new Set();
  }

  subscribe = (listener) => {
    this._listeners.add(listener);
    return () => {
      this._listeners.delete(listener);
    };
  };

  /** The text kept under `key`, or null. */
  get(key) {
    return this._kept.get(key)?.text ?? null;
  }

  /** Keep `text` under `key`, or nothing for null. `unsaved` says whether
   * losing it loses anything, which an edit not yet begun does not. */
  set(key, text, unsaved = !!text?.trim()) {
    if (text === null) this._kept.delete(key);
    else this._kept.set(key, { text, unsaved });
    this._listeners.forEach((fn) => fn());
  }

  /** Drop the edits of comments that `exists` says are gone. */
  keepEditsOf(exists) {
    for (const key of [...this._kept.keys()]) {
      if (typeof key !== 'string' || !key.startsWith(EDIT)) continue;
      if (!exists(key.slice(EDIT.length))) this.set(key, null);
    }
  }

  /** Keep `text` as unsaved while `send` is out, and answer what it answers. */
  async whileSending(text, send) {
    const key = {};
    this.set(key, text);
    try {
      return await send();
    } finally {
      this.set(key, null);
    }
  }

  /** How many of them would be lost. */
  get unsaved() {
    return [...this._kept.values()].filter((d) => d.unsaved).length;
  }

  clear() {
    this._kept.clear();
    this._listeners.forEach((fn) => fn());
  }
}
