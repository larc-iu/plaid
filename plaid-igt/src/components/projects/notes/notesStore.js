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

const deleted = async (promise) => {
  try {
    await promise;
  } catch (err) {
    if (statusOf(err) !== 404) throw err;
  }
};

export const notesStore = (client, userId, projectId) => {
  const prefix = `igt:grammar-note:${projectId}:`;
  const filesOf = (noteId) => `${prefix}file:${noteId}:`;
  const removeUnder = async (under) => {
    const entries = await client.userData.list(userId, { prefix: under });
    for (const { key } of entries) await deleted(client.userData.delete(userId, key));
  };
  const noteOf = (entry) => ({
    note: { ...entry.value, id: entry.key.slice(prefix.length) },
    version: entry.version,
  });
  const read = async (id) => {
    try {
      return noteOf(await client.userData.get(userId, `${prefix}${id}`));
    } catch (err) {
      if (statusOf(err) === 404) return null;
      throw err;
    }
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
        const there = await read(id);
        if (!there || written({ ...there.note, id }) !== written({ ...value, id })) throw err;
        return there.version;
      }
    },

    /** Delete a note and its files, the files first, so that none is left with
     * no note to reach it by. */
    async remove(id) {
      await removeUnder(filesOf(id));
      await deleted(client.userData.delete(userId, `${prefix}${id}`));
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

    async removeFile(noteId, fileId) {
      await removeUnder(`${filesOf(noteId)}${fileId}:`);
    },
  };
};
