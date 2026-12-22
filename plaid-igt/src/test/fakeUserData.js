// The per-person store of core, in memory, for the tests of what a note keeps
// there: a client with `userData` over `held`, a map from "user key" to value.

import { escapeJsRegex } from '@ui/lib/jsRegex.js';

const notFound = () => Object.assign(new Error('Not found'), { status: 404 });

export const fakeUserData = (held = new Map(), { valueBytes = 5_000_000 } = {}) => {
  // How often each key was written. One put in `held` by hand was written once.
  const writes = new Map();
  const versionOf = (k) => (held.has(k) ? (writes.get(k) ?? 1) : 0);
  // What the next call fails with, and what every one does.
  const fail = { next: null, always: null };
  const guard = () => {
    const err = fail.next ?? fail.always;
    fail.next = null;
    if (err) throw err;
  };
  const glob = (p) => new RegExp(`^${escapeJsRegex(p).replace(/\\\?/g, '.')}$`);
  return {
    held,
    fail,
    client: {
      server: { limits: async () => ({ userDataValueBytes: valueBytes }) },
      userData: {
        async list(user, { prefix, pattern, includeValues } = {}) {
          guard();
          return [...held]
            .filter(([k]) => k.startsWith(`${user} ${prefix}`))
            .map(([k, value]) => ({
              key: k.slice(user.length + 1),
              version: versionOf(k),
              value,
            }))
            .filter((e) => !pattern || glob(pattern).test(e.key))
            .map((e) => (includeValues ? structuredClone(e) : { key: e.key, version: e.version }));
        },
        async get(user, key) {
          guard();
          if (!held.has(`${user} ${key}`)) throw notFound();
          const k = `${user} ${key}`;
          return { key, version: versionOf(k), value: structuredClone(held.get(k)) };
        },
        async put(user, key, value, { version } = {}) {
          guard();
          const k = `${user} ${key}`;
          const now = versionOf(k);
          if (version !== undefined && version !== now) {
            throw Object.assign(new Error('version-mismatch'), {
              status: 409,
              responseData: { error: 'version-mismatch', version: now },
            });
          }
          held.set(k, structuredClone(value));
          writes.set(k, now + 1);
          return { key, version: now + 1 };
        },
        async delete(user, key) {
          guard();
          writes.delete(`${user} ${key}`);
          if (!held.delete(`${user} ${key}`)) throw notFound();
        },
      },
    },
  };
};
