// The values a field holds in a project, each with how often, most first: what
// the pattern box offers after `=`. One query a field, or one for the names of
// the documents.

import { compileSearch, countByKeys } from '@/search/index.js';
import { readEntryNames } from './entryNames.js';

/** The most documents or groups core answers with. */
const ROW_CAP = 100000;

const documentsHolding = async (client, target, field) => {
  const { results } = await client.query({
    scope: { projectIds: [target.projectId] },
    where: [['document', '?D', field ? { metadata: { [field]: { regex: '.' } } } : {}]],
    return: {
      // A dot in a field's name is no step into it.
      group: [field ? `?D.metadata.${field.replaceAll('.', '\\.')}` : '?D.name'],
      aggregates: [['count', '?D']],
    },
    limit: ROW_CAP,
  });
  return results;
};

// The rows of an `entry` field are counted by id, or by form when `spelled`.
const unitsHolding = async (client, target, { unit, field }, spelled = false) => {
  const plan = compileSearch(`${unit}[${field}]@a count by a.${field}`, target, {
    limits: await client.server.limits(),
  });
  const { rows } = await countByKeys(client, plan, { spelled });
  return rows.map((r) => [r.values[0], r.count]);
};

// [[value, n]] with the counts of a value added together, most first.
const added = (rows) => {
  const counts = new Map();
  for (const [value, n] of rows) if (value) counts.set(value, (counts.get(value) ?? 0) + n);
  return [...counts]
    .map(([value, count]) => ({ value: String(value), count }))
    .sort((a, b) => b.count - a.count || (a.value < b.value ? -1 : 1));
};

/** The options of an `entry` field: each spelling and, after one that several
 * entries share, those of them that are linked, each with `entry`
 * (readEntryNames). `spelled` and `byId` are added()'s. A spelling is counted
 * by itself, since a word linked to two entries spelled alike is one word. */
const bySpelling = (spelled, byId, names) => {
  const key = (form) => form.normalize('NFC');
  const sharing = new Map();
  for (const { value: id, count } of byId) {
    const entry = names.get(id);
    if (!entry?.shared) continue;
    const alike = sharing.get(key(entry.form)) ?? [];
    sharing.set(key(entry.form), [...alike, { value: entry.form, count, entry }]);
  }
  return spelled.flatMap((option) => [option, ...(sharing.get(key(option.value)) ?? [])]);
};

/** [{ value, count, entry? }], most first, for the `values` of a completion
 * (src/search/complete.js), or for a list of them, added together. */
export async function readValues(client, project, target, values) {
  const fields = [values].flat();
  const rowsOf = async (read) => added((await Promise.all(fields.map(read))).flat());
  if (fields.every((one) => one.field === 'entry')) {
    const [spelled, byId, names] = await Promise.all([
      rowsOf((one) => unitsHolding(client, target, one, true)),
      rowsOf((one) => unitsHolding(client, target, one)),
      readEntryNames(client, project),
    ]);
    return bySpelling(spelled, byId, names);
  }
  return rowsOf((one) =>
    'document' in one
      ? documentsHolding(client, target, one.document)
      : unitsHolding(client, target, one),
  );
}
