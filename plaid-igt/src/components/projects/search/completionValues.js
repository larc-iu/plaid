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
      group: [field ? `?D.metadata.${field}` : '?D.name'],
      aggregates: [['count', '?D']],
    },
    limit: ROW_CAP,
  });
  return results;
};

const unitsHolding = async (client, target, { unit, field }) => {
  const plan = compileSearch(`${unit}[${field}]@a count by a.${field}`, target, {
    limits: await client.server.limits(),
  });
  const { rows } = await countByKeys(client, plan);
  return rows.map((r) => [r.values[0], r.count]);
};

/** The value counts of an `entry` field out of those by entry id: one for each
 * spelling, and after it one for each entry of several that share it, with
 * `entry` (readEntryNames). */
const bySpelling = (counts, names) => {
  const spelled = new Map();
  for (const [id, count] of counts) {
    const entry = names.get(id);
    if (!entry?.form) continue;
    if (!spelled.has(entry.form)) spelled.set(entry.form, { count: 0, entries: [] });
    const of = spelled.get(entry.form);
    of.count += count;
    if (entry.shared) of.entries.push({ value: entry.form, count, entry });
  }
  return [...spelled].flatMap(([value, { count, entries }]) => [{ value, count }, ...entries]);
};

/** [{ value, count, entry? }] for the `values` of a completion (src/search/complete.js),
 * or for a list of them, added together. */
export async function readValues(client, project, target, values) {
  const read = (one) =>
    'document' in one
      ? documentsHolding(client, target, one.document)
      : unitsHolding(client, target, one);
  const fields = [values].flat();
  const rows = (await Promise.all(fields.map(read))).flat();
  const counts = new Map();
  for (const [value, n] of rows) if (value) counts.set(value, (counts.get(value) ?? 0) + n);
  const found = fields.some((one) => one.field === 'entry')
    ? bySpelling(counts, await readEntryNames(client, project))
    : [...counts].map(([value, count]) => ({ value: String(value), count }));
  // Stable, so a spelling stays before the entries that share it.
  const order = (a, b) => (a.value === b.value ? 0 : a.value < b.value ? -1 : 1);
  return found.sort((a, b) => b.count - a.count || order(a, b));
}
