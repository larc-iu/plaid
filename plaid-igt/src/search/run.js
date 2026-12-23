// Asking a plan's queries (compile.js) and adding up the answers.

import { compileSearch } from './compile.js';
import { SearchPatternError } from './errors.js';
import { letterCases } from './letterCases.js';

const total = (rows) => rows.reduce((n, r) => n + r.at(-1), 0);

/** { total, byDoc: [[document id, n]] most first, sentences }: how many
 * results, where, and in how many sentences (null when they are sentences). */
export async function countResults(client, plan) {
  const inSentences = plan.sentences();
  const [docs, sentences] = await Promise.all([
    client.query(plan.byDoc()),
    inSentences && client.query(inSentences),
  ]);
  const byDoc = docs.results.map(([id, n]) => [String(id), n]).sort((a, b) => b[1] - a[1]);
  return {
    total: total(byDoc),
    byDoc,
    sentences: inSentences ? (sentences.results[0]?.[0] ?? 0) : null,
  };
}

/** The results in `documentIds`: a map from document id to [[result ids]]. */
export async function findResults(client, plan, documentIds) {
  const { results, truncated } = await client.query(plan.hits(documentIds));
  const byDoc = new Map(documentIds.map((id) => [id, []]));
  for (const [doc, ...ids] of results) byDoc.get(String(doc)).push(ids.map(String));
  return { byDoc, truncated: Boolean(truncated) };
}

/**
 * What a plan for a change is to change: { byDoc, truncated }, `byDoc` a map
 * from document id to the ids of its matched tokens, each once. `truncated`
 * when core answers with only a part of them.
 */
export async function findTargets(client, plan) {
  const { results, truncated } = await client.query(plan.targets());
  const byDoc = new Map();
  for (const [doc, id] of results) {
    const key = String(doc);
    if (!byDoc.has(key)) byDoc.set(key, new Set());
    byDoc.get(key).add(String(id));
  }
  return { byDoc, truncated: Boolean(truncated) };
}

/**
 * The rows of `count by`: { keys, rows: [{ values: [...], count }], truncated }.
 * A key's value is its text, an entry's its id (its form when `spelled`), and a
 * document's { id, name }.
 */
export async function countByKeys(client, plan, { spelled = false } = {}) {
  const { keys, distinct, queries } = plan.values({ spelled });
  const answers = await Promise.all(queries.map((q) => client.query(q)));
  const width = keys.reduce((n, k) => n + (k.kind === 'doc' ? 2 : 1), 0);
  const rows = new Map();
  for (const { results } of answers) {
    for (const row of results) {
      const id = JSON.stringify(row.slice(0, width));
      if (!rows.has(id)) rows.set(id, { cells: row.slice(0, width), count: 0, seen: new Set() });
      const r = rows.get(id);
      if (distinct) r.seen.add(row.slice(width, -1).join(' '));
      else r.count += row.at(-1);
    }
  }
  return {
    keys,
    truncated: answers.some((a) => a.truncated),
    rows: [...rows.values()].map(({ cells, count, seen }) => {
      const left = [...cells];
      return {
        values: keys.map((k) => {
          const value = left.shift();
          return k.kind === 'doc' ? { id: String(value), name: left.shift() } : String(value);
        }),
        count: distinct ? seen.size : count,
      };
    }),
  };
}

/**
 * The values a pattern looks for in their exact case that the project also has
 * in another (letterCases.js): [{ unit, field, text, anyCase, others:
 * [{ value, count }] }], the most frequent first and none without `others`. A
 * value the pattern names itself is not one of them.
 */
export async function otherCases(client, src, target, { limits } = {}) {
  const found = await Promise.all(
    letterCases(src).map(async ({ pattern, named, ...test }) => {
      const nfc = new Set(named.map((text) => text.normalize('NFC')));
      let plan;
      try {
        plan = compileSearch(pattern, target, { limits });
      } catch (err) {
        // A text too long to be written as a regular expression.
        if (err instanceof SearchPatternError) return { ...test, others: [] };
        throw err;
      }
      const { rows } = await countByKeys(client, plan);
      const others = rows
        .map(({ values: [value], count }) => ({ value, count }))
        .filter(({ value }) => !nfc.has(value.normalize('NFC')))
        .sort((a, b) => b.count - a.count);
      return { ...test, others };
    }),
  );
  return found.filter(({ others }) => others.length);
}
