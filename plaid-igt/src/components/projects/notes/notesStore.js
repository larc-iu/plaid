// Where grammar notes live. Everything that reads or writes one goes through
// here, so another home for them changes this file alone.
//
// Each person's notes are in core's per-person store (`userData`), one value a
// note under `igt:grammar-note:<project id>:<note id>`. The write is whole, and
// names the version it was made from: one made from an older version, in another
// tab, is refused with 409. The text of a file of a note is beside it, in parts that
// each fit one value, under
// `igt:grammar-note:<project id>:file:<note id>:<file id>:part:<n>`.

import { statusOf } from '@ui/lib/errors.js';
import { t } from '@ui/lib/i18n.js';

// A note id as the store's key search writes it, so that a listing never
// brings back the text of the files kept beside the notes.
const ANY_ID = [8, 4, 4, 4, 12].map((n) => '?'.repeat(n)).join('-');

// A note holds up to a few hundred kilobytes of prose, so a page is short.
const PAGE = 20;

// A value as text, whatever order its keys are in.
const written = (value) =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );

// What a call answers, or null when there is no such entry.
const there = async (promise) => {
  try {
    return await promise;
  } catch (err) {
    if (statusOf(err) === 404) return null;
    throw err;
  }
};

export const notesStore = (client, userId, projectId) => {
  const prefix = `igt:grammar-note:${projectId}:`;
  const filesOf = (noteId) => `${prefix}file:${noteId}:`;
  const removeUnder = async (under) => {
    const entries = await client.userData.list(userId, { prefix: under });
    for (const { key } of entries) await there(client.userData.delete(userId, key));
  };
  const noteOf = (entry) => ({
    note: { ...entry.value, id: entry.key.slice(prefix.length) },
    version: entry.version,
  });
  const read = async (id) => {
    const entry = await there(client.userData.get(userId, `${prefix}${id}`));
    return entry && noteOf(entry);
  };
  return {
    /** Every note of this person in this project, as { note, version }. */
    async list() {
      const entries = await client.userData.list(userId, {
        prefix,
        pattern: `${prefix}${ANY_ID}`,
        includeValues: true,
        pageSize: PAGE,
      });
      return entries.map(noteOf);
    },

    /** One note as { note, version }, or null when it is not there. */
    read,

    /** Write a note made from `version`, 0 for a new one. Answers its version. */
    async save({ id, ...value }, version) {
      try {
        const put = await client.userData.put(userId, `${prefix}${id}`, value, { version });
        return put.version;
      } catch (err) {
        if (statusOf(err) !== 409) throw err;
        // This same write may have landed before, with its answer lost.
        const now = await read(id);
        if (!now || written(now.note) !== written({ ...value, id })) throw err;
        return now.version;
      }
    },

    /** Delete a note and its files, the files first, so that none is left with
     * no note to reach it by. */
    async remove(id) {
      await removeUnder(filesOf(id));
      await there(client.userData.delete(userId, `${prefix}${id}`));
    },

    /** Keep a file's parts. One that fails leaves none of them. */
    async saveFile(noteId, { id, parts }) {
      const under = `${filesOf(noteId)}${id}:`;
      try {
        for (const [n, part] of parts.entries()) {
          await client.userData.put(userId, `${under}part:${n}`, part);
        }
      } catch (err) {
        await removeUnder(under).catch(() => {});
        throw err;
      }
    },

    /** A file's text, its parts put together. */
    async readFile(noteId, { id, name, chunks }) {
      const parts = [];
      for (let n = 0; n < chunks; n += 1) {
        const part = await there(client.userData.get(userId, `${filesOf(noteId)}${id}:part:${n}`));
        if (!part) throw new Error(t('{name} is no longer stored.', { name }));
        parts.push(part.value);
      }
      return parts.join('');
    },

    async removeFile(noteId, fileId) {
      await removeUnder(`${filesOf(noteId)}${fileId}:`);
    },
  };
};
