import {
  humanizeError,
  isProjectFull,
  isUnknownOutcome,
  isUnreachable,
  statusOf,
} from '../../lib/errors.js';
import { createOnce } from '../../lib/createOnce.js';
import { projectFullError } from '../../lib/projectRoom.js';
import { holdReload } from '../../lib/holdReload.js';
import { holdRun } from '../../hooks/useSavingGuard.js';
import { notifyError, notifySuccess } from '../../lib/notify.js';
import { t } from '../../lib/i18n.js';
import { fileSize } from '../assistant/attachments.js';

// The files on their way to a project, one line of them per project.
//
// The line belongs to the project and not to the Files page, so an upload goes
// on while the person works in another tab of the project or in a document, and
// the page shows it again when they come back. Files go up one at a time, in
// the order they were chosen. While any is on its way, closing the browser tab
// asks first and the new-version dialog waits.
//
// An item is `{ key, file, state, loaded, processing, reason, final }`. `state`
// is 'checking' (its size against the server's limit), 'waiting', 'sending' or
// 'failed'. A failed one keeps its `reason`, a whole sentence, until it is sent
// again or removed, and `final` is one that no second try would help. An item
// is replaced, never changed, except for what no screen shows: `mint`, the id
// the file is made under (kept across tries, so that a try whose answer was
// lost and the next one make one file), and `abort`.
//
// A private file kept in the project (`keep`) goes up in the same line, and its
// item also has `source`, which names the private file, and `done`.

const NAME_MAX = 255;

let made = 0;

/** What is wrong with `file` before it is sent, or null. */
const refusalOf = (file, max) => {
  const { name } = file;
  if (file.size === 0) return t('{name} is empty.', { name });
  if (max && file.size > max) {
    return t('{name} is over the {max} limit.', { name, max: fileSize(max) });
  }
  if ([...name].length > NAME_MAX) return t('{name} has a name over 255 characters.', { name });
  return null;
};

/** Why an upload of `file` failed with `error`, as a whole sentence. */
const failureOf = (file, error) => {
  const { name } = file;
  if (statusOf(error) === 413 && !isProjectFull(error)) {
    const max = error.responseData?.['max-bytes'];
    return max
      ? t('{name} is over the {max} limit.', { name, max: fileSize(max) })
      : t('{name} is over the size limit.', { name });
  }
  // Whether the file arrived or not, sending it again makes no second one.
  const reason =
    isUnknownOutcome(error) || isUnreachable(error)
      ? t('Failed to reach the server. Check your connection and try again.')
      : humanizeError(error, t('Failed to upload the file.'));
  return t('{name}: {reason}', { name, reason });
};

class FileUploads {
  constructor(client, projectId) {
    this._client = client;
    this._projectId = projectId;
    this.items = [];
    // How many files have landed, for a read of the list to tell that one did
    // while it was on the wire.
    this.landed = 0;
    this._changed = new Set();
    // The Files pages open on the project: `{ landed(file), stale() }`.
    this._pages = new Set();
    this._running = false;
    // The private files being read, to be kept: their `source`.
    this._reading = new Set();
  }

  subscribe = (fn) => {
    this._changed.add(fn);
    return () => this._changed.delete(fn);
  };

  snapshot = () => this.items;

  /**
   * A Files page is open. `landed(file)` hands it a file as the server stored
   * it, and `stale()` says that the server may hold one the page does not show.
   */
  watch(page) {
    this._pages.add(page);
    return () => this._pages.delete(page);
  }

  _set(items) {
    this.items = items;
    this._changed.forEach((fn) => fn());
  }

  _patch(key, changes) {
    this._set(this.items.map((it) => (it.key === key ? { ...it, ...changes } : it)));
  }

  _has(key) {
    return this.items.some((it) => it.key === key);
  }

  async _limit() {
    try {
      // The client keeps the answer, so this asks the server once.
      return (await this._client.server.limits())?.mediaFileBytes ?? null;
    } catch {
      return null;
    }
  }

  /** Whether the private file `source` is on its way to the project. */
  isKeeping(source) {
    return (
      this._reading.has(source) ||
      this.items.some((it) => it.source === source && it.state !== 'failed')
    );
  }

  /**
   * Send a copy of a private file, one of a conversation or of a note, which
   * `source` names. `read()` resolves to it as a File, and what it throws is
   * thrown on. `done(file)` is called once the project has it. While one is on
   * its way nothing more is sent, and one that failed is sent again under its
   * own id, so that a lost answer makes no second file.
   */
  async keep(source, read, done) {
    if (this.isKeeping(source)) return;
    const failed = this.items.find((it) => it.source === source);
    if (failed && !failed.final) {
      this.retry(failed.key);
      return;
    }
    if (failed) this.remove(failed.key);
    this._reading.add(source);
    this._set(this.items);
    try {
      const file = await read();
      this.add([file], { source, done });
    } finally {
      this._reading.delete(source);
      this._set(this.items);
    }
  }

  /** Send `files`, after those already in the line. */
  async add(files, kept = {}) {
    const items = files.map((file) => ({
      ...kept,
      key: (made += 1),
      file,
      state: 'checking',
      loaded: 0,
      mint: { current: null },
    }));
    this._set([...this.items, ...items]);
    const max = await this._limit();
    const added = new Set(items.map((it) => it.key));
    this._set(
      this.items.map((it) => {
        if (!added.has(it.key)) return it;
        const reason = refusalOf(it.file, max);
        return reason
          ? { ...it, state: 'failed', reason, final: true }
          : { ...it, state: 'waiting' };
      }),
    );
    await this._run();
  }

  /** Send a failed one again, after those already in the line. */
  retry(key) {
    const item = this.items.find((it) => it.key === key);
    if (item?.state !== 'failed') return;
    this._set([
      ...this.items.filter((it) => it !== item),
      { ...item, state: 'waiting', reason: null, loaded: 0, processing: false },
    ]);
    this._run();
  }

  /** Take one out of the line, and stop it if it is going up. */
  remove(key) {
    const item = this.items.find((it) => it.key === key);
    if (!item) return;
    this._set(this.items.filter((it) => it !== item));
    if (item.state === 'sending') item.abort.abort();
    // One whose answer was lost may have landed.
    else if (item.sent) this._stale();
  }

  _stale() {
    this._pages.forEach((page) => page.stale());
  }

  async _run() {
    if (this._running) return;
    this._running = true;
    const release = [holdReload(), holdRun()];
    const names = [];
    try {
      for (;;) {
        const item = this.items.find((it) => it.state === 'waiting');
        if (!item) break;
        if (!(await this._send(item))) continue;
        if (item.done) item.done(item.file);
        else names.push(item.file.name);
      }
    } finally {
      release.forEach((fn) => fn());
      this._running = false;
    }
    if (names.length === 1) notifySuccess(t('{name} uploaded.', { name: names[0] }));
    else if (names.length) {
      notifySuccess(t('{n, plural, one {# file} other {# files}} uploaded.', { n: names.length }));
    }
  }

  // Send one item. True when the server has it.
  async _send({ key, file, mint, sent }) {
    const abort = new AbortController();
    this._patch(key, { state: 'sending', abort });
    try {
      // A folder, or a file moved or changed since it was chosen, fails here
      // with a reason. Sent, it would look like a connection that broke.
      await file.slice(0, 1).arrayBuffer();
    } catch {
      if (this._has(key)) {
        this._failed(key, file, t('{name} cannot be read.', { name: file.name }));
      }
      return false;
    }
    // Not for one sent before, which may be in the project already.
    const full = !sent && (await projectFullError(this._client, this._projectId, file.size));
    if (abort.signal.aborted) return false;
    if (full) {
      this._failed(key, file, failureOf(file, full));
      return false;
    }
    try {
      const stored = await createOnce(mint, (id) =>
        this._client.files.create(this._projectId, file, {
          id,
          signal: abort.signal,
          onProgress: ({ loaded, total }) =>
            this._patch(key, {
              loaded: Math.min(loaded, file.size),
              processing: total !== null && loaded >= total,
            }),
        }),
      );
      this.landed += 1;
      this._set(this.items.filter((it) => it.key !== key));
      // An id an earlier try had used answers as the id alone (createOnce).
      if (stored.name) this._pages.forEach((page) => page.landed(stored));
      else this._stale();
      return true;
    } catch (error) {
      // Canceled. The last bytes may have gone up all the same.
      if (abort.signal.aborted) this._stale();
      else this._failed(key, file, failureOf(file, error), { sent: true });
      return false;
    }
  }

  _failed(key, file, reason, more) {
    this._patch(key, { state: 'failed', reason, ...more });
    // With no Files page open, nothing else says it.
    if (!this._pages.size) notifyError(reason, t('Not uploaded'));
  }
}

// By client, so that nobody who signs in later sees another person's.
const byClient = new WeakMap();

/** The uploads of a project, the same for as long as the person is signed in. */
export const fileUploads = (client, projectId) => {
  if (!byClient.has(client)) byClient.set(client, new Map());
  const byProject = byClient.get(client);
  if (!byProject.has(projectId)) byProject.set(projectId, new FileUploads(client, projectId));
  return byProject.get(projectId);
};
