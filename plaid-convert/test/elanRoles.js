// The roles of the ELAN import's rows for its tests, read off the rows
// (compareSchemas' nodes) alone, as the table sets them from what the files
// state (table.js structuralOf), and a session holding them. A test of what
// a set of roles builds gives them here rather than through the table.

import { anchorOf, ROLES } from '../src/igt/import/elan/schema.js';
import { adoptBatch as adopt } from '../src/igt/import/elan/session.js';

const SUBDIVISIONS = new Set(['Symbolic_Subdivision', 'Time_Subdivision']);
const FIELD_AT = {
  [ROLES.UTTERANCE]: ROLES.SENTENCE_FIELD,
  [ROLES.WORD]: ROLES.WORD_FIELD,
  [ROLES.MORPHEME]: ROLES.MORPH_FIELD,
};

/**
 * What each row is, from the rows chosen (`chosen`, their `roles`) and what
 * the files state alone, as the table sets it (table.js structuralOf), read
 * off the rows alone with no files. Null for a row not chosen. In tree order:
 *
 *   - a tier with no annotations, or under a tier left out, is left out;
 *   - a subtitle file's cue tier is the sentences;
 *   - any other top tier is not chosen;
 *   - under the sentences their one subdivision with annotations is the
 *     words, and under the words their one subdivision the morphemes;
 *   - a one-to-one tier (Symbolic_Association) is a field of the sentence,
 *     word or morpheme it hangs from;
 *   - anything else, and anything under a tier not chosen, is not chosen.
 */
export function presetRoles(comparison, roles, chosen = new Set(Object.keys(roles))) {
  const nodes = comparison?.nodes ?? [];
  const subtitles = new Set(
    (comparison?.files ?? []).filter((f) => f.subtitles).map((f) => f.fileName),
  );
  // How many subdivisions with annotations each row has under it, the most
  // in any one set of files.
  const subdivisions = new Map();
  for (const g of comparison?.groups ?? []) {
    const count = new Map();
    for (const n of g.nodes) {
      if (!n.parentKey || !n.annotationCount || !SUBDIVISIONS.has(n.stereotype)) continue;
      const parent = g.rowOf.get(n.parentKey);
      count.set(parent, (count.get(parent) ?? 0) + 1);
    }
    for (const [k, n] of count) subdivisions.set(k, Math.max(n, subdivisions.get(k) ?? 0));
  }
  const out = {};
  for (const n of nodes) {
    if (chosen.has(n.key)) {
      out[n.key] = roles[n.key] ?? null;
      continue;
    }
    const parent = n.parentKey ? out[n.parentKey] : undefined;
    if (!n.annotationCount || parent === ROLES.OFF) out[n.key] = ROLES.OFF;
    else if (!n.parentKey) {
      out[n.key] =
        n.files.length && n.files.every((f) => subtitles.has(f)) ? ROLES.UTTERANCE : null;
    } else if (parent == null) out[n.key] = null;
    else if (n.stereotype === 'Symbolic_Association') {
      out[n.key] = FIELD_AT[out[anchorOf(nodes, n, out)?.key]] ?? null;
    } else if (
      SUBDIVISIONS.has(n.stereotype) &&
      subdivisions.get(n.parentKey) === 1 &&
      (parent === ROLES.UTTERANCE || parent === ROLES.WORD)
    ) {
      out[n.key] = parent === ROLES.UTTERANCE ? ROLES.WORD : ROLES.MORPHEME;
    } else out[n.key] = null;
  }
  return out;
}

// A session (session.js) with roles, for a test of what they build: the
// roles chosen by key, every other row what presetRoles sets it to, and the
// rows not chosen waiting, as tableSession gives them.
const withRoles = (s, roles, chosen) => {
  const all = presetRoles(s.comparison, roles, chosen);
  return {
    ...s,
    roles: all,
    rolesChosen: chosen,
    notChosen: new Set(Object.keys(all).filter((k) => all[k] == null)),
  };
};

/** session.js adoptBatch, every row as the files' structure sets it. */
export const adoptBatch = (s, parsed) => withRoles(adopt(s, parsed), {}, new Set());

/** A row given a role, the rows chosen before keeping theirs. */
export const setRole = (s, key, role) =>
  withRoles(s, { ...s.roles, [key]: role }, new Set([...(s.rolesChosen ?? []), key]));

/** Rows given roles and field names, by key, as if each were chosen. */
export function applyMapping(s, { roles = {}, names = {} }) {
  const keys = new Set(s.comparison.nodes.map((n) => n.key));
  const given = Object.fromEntries(Object.entries(roles).filter(([k]) => keys.has(k)));
  const out = withRoles(
    s,
    { ...s.roles, ...given },
    new Set([...(s.rolesChosen ?? []), ...Object.keys(given)]),
  );
  const named = Object.fromEntries(Object.entries(names).filter(([k]) => keys.has(k)));
  return { ...out, fieldNames: { ...out.fieldNames, ...named } };
}

/** A row's field named. */
export const setName = (s, key, name) => ({ ...s, fieldNames: { ...s.fieldNames, [key]: name } });

/** Where a sentence row's text comes from (TEXT_FROM). */
export const setTextFrom = (s, key, from) => ({ ...s, textFrom: { ...s.textFrom, [key]: from } });
