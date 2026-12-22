// Asking a plan's queries (compile.js) and adding up the answers.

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

/** The tokens in `documentIds` that each element of the pattern matched, where
 * the results do not tell (a plan's marks()): a map from token id to a set of
 * indexes in the plan's `elements`. */
export async function findMarks(client, plan, documentIds) {
  const { elements, queries } = plan.marks();
  const answers = await Promise.all(
    documentIds.length ? queries(documentIds).map((q) => client.query(q)) : [],
  );
  const tokens = new Map();
  answers.forEach(({ results }, i) => {
    for (const [, id] of results) {
      const key = String(id);
      if (!tokens.has(key)) tokens.set(key, new Set());
      tokens.get(key).add(elements[i]);
    }
  });
  return tokens;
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
 * A key's value is its text, an entry's its id, and a document's { id, name }.
 */
export async function countByKeys(client, plan) {
  const { keys, distinct, queries } = plan.values();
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
