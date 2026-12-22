// The values a field holds in a project, each with how often, most first: what
// the pattern box offers after `=`. One query a field, or one for the names of
// the documents.

import { readVocabulary } from '@/domain/vocabCache';
import { compileSearch, countByKeys } from '@/search/index.js';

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

const unitsHolding = async (client, project, target, { unit, field }) => {
  const plan = compileSearch(`${unit}[${field}]@a count by a.${field}`, target, {
    limits: await client.server.limits(),
  });
  const { rows } = await countByKeys(client, plan);
  if (field !== 'entry') return rows.map((r) => [r.values[0], r.count]);
  // An entry is counted by its id and asked for by its form.
  const vocabs = await Promise.all((project.vocabs || []).map((v) => readVocabulary(client, v.id)));
  const forms = new Map(vocabs.flatMap((v) => (v.items || []).map((i) => [String(i.id), i.form])));
  return rows.map((r) => [forms.get(r.values[0]), r.count]);
};

/** [{ value, count }] for the `values` of a completion (src/search/complete.js),
 * or for a list of them, added together. */
export async function readValues(client, project, target, values) {
  const read = (one) =>
    'document' in one
      ? documentsHolding(client, target, one.document)
      : unitsHolding(client, project, target, one);
  const rows = (await Promise.all([values].flat().map(read))).flat();
  const counts = new Map();
  for (const [value, n] of rows) if (value) counts.set(value, (counts.get(value) ?? 0) + n);
  return [...counts]
    .map(([value, count]) => ({ value: String(value), count }))
    .sort((a, b) => b.count - a.count || (a.value < b.value ? -1 : 1));
}
