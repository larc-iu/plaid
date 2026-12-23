import { test, expect } from './fixtures.js';
import { initLayers, makeClient, resolveLayers } from './fixtureProject.js';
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
import { wordValueSpec } from '../../plaid-convert/src/igt/domain/igtConfig.js';
import { unitsOf } from '../src/search/check.js';
import { parse } from '../src/search/parser.js';

// What search patterns mean, against core itself: each compiled pattern finds
// what a reading of it by hand finds (searchOracle.js) in a small made-up
// project. No page is opened.

let client;
let corpus;
let limits;

test.beforeAll(async () => {
  client = makeClient();
  corpus = await createSearchCorpus(client, { name: `search meaning ${Date.now()}` });
  corpus.target = { ...searchTarget(corpus.project), entries: corpus.entries };
  // One link over the first and the last word of each document.
  const linked = corpus.documents.flatMap((d) => {
    const words = d.sentences.flatMap((x) => x.words).filter((w) => !w.ignored);
    const link = d.sentences.flatMap((x) => x.words.flatMap((w) => w.links))[0];
    return link && words.length > 1 ? [{ entry: link.entry, on: [words[0], words.at(-1)] }] : [];
  });
  expect(linked.length).toBeGreaterThan(0);
  for (const { entry, on } of linked)
    await client.vocabLinks.create(
      entry.id,
      on.map((w) => w.id),
    );
  for (const { entry, on } of linked) for (const w of on) w.links.push({ entry, metadata: {} });
  limits = await client.server.limits();
});
test.afterAll(async () => {
  if (corpus) await client.projects.delete(corpus.projectId);
});

// The documents as a page reads them, each read once.
const raws = new Map();
const rawOf = (id) => {
  if (!raws.has(id)) raws.set(id, client.documents.get(id, true));
  return raws.get(id);
};

/** Every token marked in the sentences with a result, with each element of the
 * pattern it matched, as readByHand has them. */
const markedTokens = async (plan, byDoc, documents) => {
  const pairs = [];
  for (const { id, sentences = [] } of documents) {
    const found = new Set(byDoc.get(id).flat());
    const elementsIn = plan.matcher(await rawOf(id));
    for (const s of sentences) {
      const tokens = [s, ...s.words, ...s.words.flatMap((w) => w.morphemes)];
      if (!tokens.some((x) => found.has(x.id))) continue;
      for (const [token, at] of elementsIn(s.id))
        for (const i of at) pairs.push(`${token} ${plan.elements[i].start}`);
    }
  }
  return pairs.sort();
};

const answer = async (pattern, { target, documents } = corpus) => {
  const plan = compileSearch(pattern, target, { limits });
  const [counts, { byDoc }] = await Promise.all([
    countResults(client, plan),
    findResults(
      client,
      plan,
      documents.map((d) => d.id),
    ),
  ]);
  const rows = plan.kind === 'values' ? (await countByKeys(client, plan)).rows : null;
  const ids = [...byDoc.values()].flat().map((r) => r.join(' '));
  return {
    total: counts.total,
    sentences: counts.sentences,
    byDoc: Object.fromEntries(counts.byDoc),
    results: [...new Set(ids)].sort(),
    matched: await markedTokens(plan, byDoc, documents),
    rows: rows && rows.map((r) => [r.values.map((v) => v.id ?? v), r.count]).sort(),
  };
};
const byHand = (pattern) => {
  const tree = parse(pattern);
  const read = readByHand(tree, corpus.documents);
  const ofSentences = unitsOf(tree.seq)[0] === 's';
  return {
    total: read.total,
    sentences: ofSentences ? null : read.sentences,
    byDoc: Object.fromEntries(read.byDoc),
    results: [...read.results].sort(),
    matched: [...read.matched].sort(),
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
      expect(err.message, pattern).toMatch(/combine in too many ways|too large to run/);
      continue;
    }
    expect(got, pattern).toEqual(byHand(pattern));
    if (got.total) found += 1;
  }
  expect(found).toBeGreaterThan(75);
});

// More of the same, where many tests name an entry by its id. Two of the four
// are spelled ka.
test('patterns that name entries by id find what a reading by hand finds', async () => {
  test.setTimeout(240_000);
  let found = 0;
  const patterns = randomPatterns(seeded(23), 400, corpus.entries).filter((p) =>
    p.includes('entry.id'),
  );
  expect(patterns.length).toBeGreaterThan(80);
  for (const pattern of patterns) {
    let got;
    try {
      got = await answer(pattern);
    } catch (err) {
      if (err.name !== 'SearchPatternError') throw new Error(pattern, { cause: err });
      expect(err.message, pattern).toMatch(/combine in too many ways|too large to run/);
      continue;
    }
    expect(got, pattern).toEqual(byHand(pattern));
    if (got.total) found += 1;
  }
  expect(found).toBeGreaterThan(30);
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
  'w{ m[]{2}@a } count by a.form',
  's{ w[]{2}@a } where a.form = a.form',
  // What is marked: later copies, a run, one that may be absent, and items in
  // items, but nothing between two items with `..` or `w[]*`.
  'w[`Part of Speech`="v"] w[]* w[`Part of Speech`="n"]',
  's{ m[gloss="-NEG"], w[form=/k/], !m[gloss="dog"] }',
  's{ w[form]{ m[gloss] m[] } }',
  // Morphemes side by side, over the end of a word and in one.
  'm[] m[]',
  'm[gloss] m[gloss]',
  'm[]{4}',
  'w{ m[]{2} }',
  's{ m[gloss] m[] $ }',
  's{ !( m[gloss="go"] m[gloss] ) }',
  'w{ m[gloss] $ } w{ ^ m[gloss] }',
  '( w{ m[gloss] } .. w{ m[] m[form] } | w{ m[gloss] .. m[] m[form] } )',
  'w[form=/a/] w[form=/k/]+',
  's{ w[form=/a/] w[form=/k/]* .. w[form]? w[`Part of Speech`] }',
  '( s{ w[`Part of Speech`="v"] } | s{ m[gloss="-PST"] } )',
  's{ m[]@a, m[]@b } where a.gloss != b.gloss',
  's{ ( w[entry="ka"] | m[entry="ka"] ), ( w[entry="ba"] | m[entry="ba"] ) }',
  's{ ( w[entry]@a | m[entry]@a ), !( w[form="ba"] | m[gloss="go"] ) } count by a.entry',
]) {
  test(`counts each outermost thing once: ${pattern}`, async () => {
    const got = await answer(pattern);
    expect(got.total).toBe(got.results.length);
    expect(got.total).toBeGreaterThan(0);
    expect(got).toEqual(byHand(pattern));
  });
}

// What core decides of a mark, and that the same words are marked. The word
// counts are of a project that ignores two words by a list, one with a mark no
// letter takes in.
test.describe('a word with marks', () => {
  const WORDS = ['ká', 'to', 'ọ̀rẹ́', 'ɛ́', 'á'].map((w) => w.normalize('NFC'));
  let marks;

  test.beforeAll(async () => {
    const { id } = await client.projects.create(`search marks ${Date.now()}`);
    await initLayers(client, id);
    const layers = resolveLayers(await client.projects.get(id));
    const doc = await client.documents.create(id, 'Doc');
    const text = await client.texts.create(layers.textLayerId, doc.id, WORDS.join(' '));
    let begin = 0;
    const words = WORDS.map((w) => {
      const at = { begin, end: begin + [...w].length };
      begin = at.end + 1;
      return at;
    });
    const add = (tokenLayerId, list) =>
      client.tokens.bulkCreate(list.map((at) => ({ tokenLayerId, text: text.id, ...at })));
    await add(layers.sentenceLayerId, [{ begin: 0, end: begin - 1 }]);
    const { ids } = await add(layers.wordLayerId, words);
    const project = await client.projects.get(id);
    marks = { id, doc, ids, target: { ...searchTarget(project), wordValue: null } };
  });
  test.afterAll(async () => {
    if (marks) await client.projects.delete(marks.id);
  });

  const mark = String.fromCodePoint(0x301);
  for (const [pattern, found, list] of [
    ['w[form=/\\x{301}/]', [0, 2, 3, 4]],
    [`w[form=/${mark}/i]`, [0, 2, 3, 4]],
    ['w[form=/\\p{M}/]', [0, 2, 3, 4]],
    [`w[form=/a${mark}/]`, [0, 4]],
    ['w[form=/a/]', []],
    ['w[form!=/\\x{301}/]', [1]],
    ['w[]', [0, 1, 4], [WORDS[2], WORDS[3]]],
    ['w[]', [0, 1, 2], [WORDS[3], WORDS[4]]],
  ])
    test(`${pattern}${list ? `, ${list.join(' ')} ignored` : ''}`, async () => {
      const wordValue = list ? wordValueSpec({ type: 'blacklist', blacklist: list }) : null;
      const plan = compileSearch(pattern, { ...marks.target, wordValue }, { limits });
      const { byDoc } = await findResults(client, plan, [marks.doc.id]);
      const wanted = found.map((i) => marks.ids[i]).sort();
      expect(byDoc.get(marks.doc.id).flat().sort()).toEqual(wanted);
      if (list || !found.length) return;
      const raw = await client.documents.get(marks.doc.id, true);
      const [sentence] = raw.textLayers[0].tokenLayers.find(
        (l) => l.id === marks.target.layers.s,
      ).tokens;
      expect([...plan.matcher(raw)(sentence.id).keys()].sort()).toEqual(wanted);
    });
});

// Three sentences, one a line, whose commas, brackets and full stops are
// tokens the project ignores. Each is tagged, and so is every word but one.
test.describe('an ignored token is no word', () => {
  const SENTENCES = [
    [
      ['a', 'n'],
      [',', 'punct'],
      ['b', 'v'],
      ['.', 'punct'],
    ],
    [['(', 'punct'], ['b', 'v'], [',', 'punct'], ['.', 'punct'], ['b'], [')', 'punct']],
    [
      ['.', 'punct'],
      [',', 'punct'],
    ],
  ];
  let small;

  test.beforeAll(async () => {
    const { id } = await client.projects.create(`search ignored ${Date.now()}`);
    small = { projectId: id };
    await initLayers(client, id);
    const project = await client.projects.get(id);
    const layers = resolveLayers(project);
    small.target = searchTarget(project);
    const doc = await client.documents.create(id, 'Doc');
    small.documents = [doc];
    let body = '';
    const words = [];
    const sentences = SENTENCES.map((tokens) => {
      const begin = body.length;
      for (const [surface, pos] of tokens) {
        words.push({ begin: body.length, end: body.length + surface.length, pos });
        body += `${surface} `;
      }
      return { begin, end: body.length };
    });
    const text = await client.texts.create(layers.textLayerId, doc.id, body);
    const add = (tokenLayerId, list) =>
      client.tokens.bulkCreate(
        list.map(({ begin, end }) => ({ tokenLayerId, text: text.id, begin, end })),
      );
    await add(layers.sentenceLayerId, sentences);
    const { ids } = await add(layers.wordLayerId, words);
    const spanLayerId = small.target.fields.w.find((f) => f.name === 'Part of Speech').id;
    await client.spans.bulkCreate(
      words.flatMap(({ pos }, i) => (pos ? [{ spanLayerId, tokens: [ids[i]], value: pos }] : [])),
    );
  });
  test.afterAll(async () => {
    if (small) await client.projects.delete(small.projectId);
  });

  for (const [pattern, total, sentences] of [
    ['w', 4, 2],
    ['w[]', 4, 2],
    ['w[!pos]', 1, 1],
    ['w[pos]', 3, 2],
    ['w[pos="punct"]', 0, 0],
    ['w[pos!="v"]', 1, 1],
    ['w[form]', 4, 2],
    ['w[!form]', 0, 0],
    ['w[form!="a"]', 3, 2],
    ['w[form="a"] w[form="b"]', 1, 1],
    ['w[form="b"] w[form="b"]', 1, 1],
    ['w[form="b"]{2}', 1, 1],
    ['w[form="a"] .. w[pos="v"]', 1, 1],
    ['w[] w[]', 2, 2],
    ['w[] w[] w[]', 0, 0],
    ['s{ w[pos="v"] $ }', 1],
    ['s{ w[!pos] $ }', 1],
    ['s{ ^ w[form="b"] }', 1],
    ['s{ ^ w[] w[] $ }', 2],
    ['s{ ^ w[form="b"]+ $ }', 1],
    ['s{ ^ w[form="a"] w[pos="v"]* $ }', 1],
    ['s{ !w[] }', 1],
    ['s{ !( w[pos="n"] w[pos="v"] ) }', 2],
  ])
    test(pattern, async () => {
      const got = await answer(pattern.replaceAll('pos', '`Part of Speech`'), small);
      expect(got).toMatchObject({ total, sentences: sentences ?? null });
      expect(got.results).toHaveLength(total);
    });

  test('w[]@a count by a.pos', async () => {
    const { rows } = await answer('w[]@a count by a.`Part of Speech`', small);
    expect(rows).toEqual([
      [['n'], 1],
      [['v'], 2],
    ]);
  });
});
