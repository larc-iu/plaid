// The per-person store of core, in memory, for the tests of what a note keeps
// there: a client with `userData` over `held`, a map from "user key" to value.

import { escapeJsRegex } from '@ui/lib/jsRegex.js';

const notFound = () => Object.assign(new Error('Not found'), { status: 404 });

export const fakeUserData = (held = new Map(), { valueBytes = 5_000_000 } = {}) => {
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
            .map(([k, value]) => ({ key: k.slice(user.length + 1), value }))
            .filter((e) => !pattern || glob(pattern).test(e.key))
            .map((e) => (includeValues ? structuredClone(e) : { key: e.key }));
        },
        async get(user, key) {
          guard();
          if (!held.has(`${user} ${key}`)) throw notFound();
          return { key, value: structuredClone(held.get(`${user} ${key}`)) };
        },
        async put(user, key, value) {
          guard();
          held.set(`${user} ${key}`, structuredClone(value));
        },
        async delete(user, key) {
          guard();
          if (!held.delete(`${user} ${key}`)) throw notFound();
        },
      },
    },
  };
};
