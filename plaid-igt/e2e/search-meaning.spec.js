import { test, expect } from './fixtures.js';
import { makeClient } from './fixtureProject.js';
import { createSearchCorpus, seeded } from './searchCorpus.js';
import { readByHand } from './searchOracle.js';
import { randomPatterns } from './searchPatterns.js';
import {
  compileSearch,
  countByKeys,
  countResults,
  findResults,
  searchTarget,
} from '../src/search/index.js';
import { parse } from '../src/search/parser.js';

// What search patterns mean, against core itself: each compiled pattern finds
// what a reading of it by hand finds (searchOracle.js) in a small made-up
// project. No page is opened.

let client;
let corpus;
let target;
let limits;

test.beforeAll(async () => {
  client = makeClient();
  corpus = await createSearchCorpus(client, { name: `search meaning ${Date.now()}` });
  target = searchTarget(corpus.project);
  limits = await client.server.limits();
});
test.afterAll(async () => {
  if (corpus) await client.projects.delete(corpus.projectId);
});

const answer = async (pattern) => {
  const plan = compileSearch(pattern, target, { limits });
  const [counts, found] = await Promise.all([
    countResults(client, plan),
    findResults(
      client,
      plan,
      corpus.documents.map((d) => d.id),
    ),
  ]);
  const rows = plan.kind === 'values' ? (await countByKeys(client, plan)).rows : null;
  const ids = [...found.byDoc.values()].flat().map((r) => r.join(' '));
  return {
    total: counts.total,
    sentences: counts.sentences,
    byDoc: Object.fromEntries(counts.byDoc),
    results: [...new Set(ids)].sort(),
    rows: rows && rows.map((r) => [r.values.map((v) => v.id ?? v), r.count]).sort(),
  };
};
const byHand = (pattern) => {
  const tree = parse(pattern);
  const read = readByHand(tree, corpus.documents);
  const ofSentences = tree.seq.items[0].unit === 's';
  return {
    total: read.total,
    sentences: ofSentences ? null : read.sentences,
    byDoc: Object.fromEntries(read.byDoc),
    results: [...read.results].sort(),
    rows: tree.output?.keys.length ? read.rows.sort() : null,
  };
};

test('patterns written at random find what a reading by hand finds', async () => {
  test.setTimeout(240_000);
  let found = 0;
  for (const pattern of randomPatterns(seeded(11), 150)) {
    let got;
    try {
      got = await answer(pattern);
    } catch (err) {
      // The one refusal that waits for the project: a pattern too large.
      if (err.name !== 'SearchPatternError') throw new Error(pattern, { cause: err });
      expect(err.message, pattern).toContain('combine in too many ways');
      continue;
    }
    expect(got, pattern).toEqual(byHand(pattern));
    if (got.total) found += 1;
  }
  expect(found).toBeGreaterThan(75);
});

// Core's plain count counts a match once for each way its alternatives and
// its absent parts are bound. A search counts its outermost things.
for (const pattern of [
  'w[`Part of Speech` | form]',
  '( m[gloss="go"] | m[form=/a/] )',
  '( w[entry]@a | m[entry]@a )',
  'w{ ( m[gloss] | m[form] ) }',
  'w{ m[]? m[form] }',
  'm[gloss] m[]? m[form]',
  'w[] w[form]* w[]',
  '( m[gloss] m[] | m[form] )',
  's{ ( w[] | w[] w[] ), w[form] }',
  'w{ m[]@a } count by a.gloss',
  '( w[]@a | m[]@a ) count by a.form',
]) {
  test(`counts each outermost thing once: ${pattern}`, async () => {
    const got = await answer(pattern);
    expect(got.total).toBe(got.results.length);
    expect(got.total).toBeGreaterThan(0);
    expect(got).toEqual(byHand(pattern));
  });
}
