// One person's own things in a project (grammar notes, saved searches), in
// core's per-person store (`userData`): one value each, under `prefix` and the
// thing's id, a UUID the client mints. A value is read and written whole. It
// is { id, ... } here and kept without its id, which its key says.
//
// A write names the version it was made from: one made from an older version,
// in another tab, is refused with 409.

import { statusOf } from '@ui/lib/errors.js';

// An id as the store's key search writes it, so that a listing never brings
// back what is kept beside the things themselves (the files of a note).
const ANY_ID = [8, 4, 4, 4, 12].map((n) => '?'.repeat(n)).join('-');

// A value as text, whatever order its keys are in.
export const written = (value) =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );

/** What a call answers, or null when there is no such entry. */
export const there = async (promise) => {
  try {
    return await promise;
  } catch (err) {
    if (statusOf(err) === 404) return null;
    throw err;
  }
};

export const ownEntries = (client, userId, prefix) => {
  const valueOf = (entry) => ({
    value: { ...entry.value, id: entry.key.slice(prefix.length) },
    version: entry.version,
  });
  const read = async (id) => {
    const entry = await there(client.userData.get(userId, `${prefix}${id}`));
    return entry && valueOf(entry);
  };
  return {
    /** Every one, as { value, version }, read `pageSize` at a time. */
    async list({ pageSize } = {}) {
      const entries = await client.userData.list(userId, {
        prefix,
        pattern: `${prefix}${ANY_ID}`,
        includeValues: true,
        pageSize,
      });
      return entries.map(valueOf);
    },

    /** One as { value, version }, or null when it is not there. */
    read,

    /** Write one made from `version`, 0 for a new one. Answers its version. */
    async save({ id, ...value }, version) {
      try {
        const put = await client.userData.put(userId, `${prefix}${id}`, value, { version });
        return put.version;
      } catch (err) {
        if (statusOf(err) !== 409) throw err;
        // This same write may have landed before, with its answer lost.
        const now = await read(id);
        if (!now || written(now.value) !== written({ ...value, id })) throw err;
        return now.version;
      }
    },

    /** Delete one, and say nothing when it is already gone. */
    async remove(id) {
      await there(client.userData.delete(userId, `${prefix}${id}`));
    },
  };
};
