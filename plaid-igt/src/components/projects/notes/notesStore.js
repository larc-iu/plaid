// Where grammar notes live. Everything that reads or writes one goes through
// here, so another home for them changes this file alone.
//
// Each person's notes are their own entries (ownEntries.js), one value a note
// under `igt:grammar-note:<project id>:<note id>`. The text of a file of a note
// is beside it, in parts that each fit one value, under
// `igt:grammar-note:<project id>:file:<note id>:<file id>:part:<n>`.

import { t } from '@ui/lib/i18n.js';
import { ownEntries, there } from '../ownEntries.js';

// A note holds up to a few hundred kilobytes of prose, so a page is short.
const PAGE = 20;

const noteOf = ({ value, version }) => ({ note: value, version });

export const notesStore = (client, userId, projectId) => {
  const prefix = `igt:grammar-note:${projectId}:`;
  const entries = ownEntries(client, userId, prefix);
  const filesOf = (noteId) => `${prefix}file:${noteId}:`;
  const removeUnder = async (under) => {
    const parts = await client.userData.list(userId, { prefix: under });
    for (const { key } of parts) await there(client.userData.delete(userId, key));
  };
  return {
    /** Every note of this person in this project, as { note, version }. */
    async list() {
      return (await entries.list({ pageSize: PAGE })).map(noteOf);
    },

    /** One note as { note, version }, or null when it is not there. */
    async read(id) {
      const read = await entries.read(id);
      return read && noteOf(read);
    },

    /** Write a note made from `version`, 0 for a new one. Answers its version. */
    save: entries.save,

    /** Delete a note and its files, the files first, so that none is left with
     * no note to reach it by. */
    async remove(id) {
      await removeUnder(filesOf(id));
      await entries.remove(id);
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
