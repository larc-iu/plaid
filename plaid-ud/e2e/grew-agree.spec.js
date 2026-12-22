import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, readToken, CORE } from './fixtures.js';
import { PlaidClient } from '@larc-iu/plaid-client';
import { parse } from '../src/grew/parser.js';
import { GrewParseError, GrewUnsupportedError } from '../src/grew/errors.js';
import {
  patternText,
  random,
  randomAnchorPattern,
  randomPattern,
  randomTree,
} from './grewAgree/generate.js';
import { KNOWN_DIFFERENCES, comparePattern, loadBank, loadConllu } from './grewAgree/compare.js';
import { shownCase, shrink } from './grewAgree/shrink.js';
import { CASES } from './grewAgree/cases.js';

// One Grew pattern is read in two places: compile.js makes a query of it for the
// search, and rewrite/match.js matches it in the browser for a rewrite rule,
// which has to match again after each change, before anything is saved. The two
// must give exactly the same matches. This holds them to it on a real core:
//
// - for random patterns over random trees (grewAgree/generate.js), where a third,
//   plain matcher (grewAgree/plainMatcher.js) that shares no code with either has
//   to agree as well, so a mistake both make shows too,
// - for every pattern of the shared list (test/fixtures/grewPatterns.json),
// - for the smallest case of each disagreement found so far (grewAgree/cases.js).
//
// What is compared, and the few differences that are known, are in
// grewAgree/compare.js.
//
// The random part is the same on every run. A failure names the seed and the
// number of the pattern and prints the smallest case it could make of it. To run
// others:
//
//   GREW_AGREE_SEEDS=1000-1499 bb e2e ud -- e2e/grew-agree.spec.js
//
// takes a range or a list (`7,12`), and GREW_AGREE_PATTERN=31 runs one pattern
// of each seed.

const HERE = dirname(fileURLToPath(import.meta.url));
const PATTERNS = JSON.parse(
  readFileSync(resolve(HERE, '../test/fixtures/grewPatterns.json'), 'utf8'),
);

const CONLLU = [
  '# sent_id = x',
  '# text = the dog saw a cat',
  '1\tthe\tthe\tDET\tDT\tDefinite=Def|PronType=Art\t2\tdet\t2:det\t_',
  '2\tdog\tdog\tNOUN\tNN\tNumber=Sing\t3\tnsubj\t3:nsubj\t_',
  '3\tsaw\tsee\tVERB\tVBD\tTense=Past|VerbForm=Fin\t0\troot\t0:root\t_',
  '4\ta\ta\tDET\tDT\tDefinite=Ind|PronType=Art\t5\tdet\t5:det\t_',
  '5\tcat\tcat\tNOUN\tNN\tNumber=Sing\t3\tobj\t3:obj\t_',
  '',
  // A multiword token over its two syntactic words.
  '# sent_id = s2',
  '# text = du pain est mangé',
  '1-2\tdu\t_\t_\t_\t_\t_\t_\t_\t_',
  '1\tde\tde\tADP\t_\t_\t3\tcase\t3:case\t_',
  '2\tle\tle\tDET\t_\tDefinite=Def|Number=Sing\t3\tdet\t3:det\t_',
  '3\tpain\tpain\tNOUN\t_\tGender=Masc|Number=Sing\t5\tnsubj:pass\t5:nsubj:pass\t_',
  '4\test\têtre\tAUX\t_\tMood=Ind|Number=Sing|Person=3|Tense=Pres\t5\taux:pass\t5:aux:pass\t_',
  '5\tmangé\tmanger\tVERB\t_\tVoice=Pass\t0\troot\t0:root\t_',
  '',
  // The enhanced graph shares the subject and relabels the conjunct.
  '# sent_id = s3',
  '# text = she sang and danced',
  '1\tshe\tshe\tPRON\tPRP\tCase=Nom|Number=Sing|Person=3\t2\tnsubj\t2:nsubj|4:nsubj\t_',
  '2\tsang\tsing\tVERB\tVBD\tTense=Past\t0\troot\t0:root\t_',
  '3\tand\tand\tCCONJ\tCC\t_\t4\tcc\t4:cc\t_',
  '4\tdanced\tdance\tVERB\tVBD\tTense=Past\t2\tconj\t2:conj:and\t_',
  '',
  // Not projective: "hearing ... on" crosses "is scheduled".
  '# sent_id = s4',
  '# text = a hearing is scheduled on the issue today',
  '1\ta\ta\tDET\tDT\tDefinite=Ind\t2\tdet\t_\t_',
  '2\thearing\thearing\tNOUN\tNN\tNumber=Sing\t4\tnsubj:pass\t_\t_',
  '3\tis\tbe\tAUX\tVBZ\tNumber=Sing|Person=3\t4\taux:pass\t_\t_',
  '4\tscheduled\tschedule\tVERB\tVBN\tVoice=Pass\t0\troot\t_\t_',
  '5\ton\ton\tADP\tIN\t_\t7\tcase\t_\t_',
  '6\tthe\tthe\tDET\tDT\tDefinite=Def\t7\tdet\t_\t_',
  '7\tissue\tissue\tNOUN\tNN\tNumber=Sing\t2\tnmod\t_\t_',
  '8\ttoday\ttoday\tNOUN\tNN\tNumber=Sing\t4\tobl:tmod\t_\t_',
  '',
  // A word with no head and no lemma, and the same lemma twice.
  '# sent_id = s5',
  '# text = be quick be bold now',
  '1\tbe\tbe\tAUX\tVB\tMood=Imp\t2\tcop\t_\t_',
  '2\tquick\tquick\tADJ\tJJ\tDegree=Pos\t0\troot\t_\t_',
  '3\tbe\tbe\tAUX\tVB\tMood=Imp\t4\tcop\t_\t_',
  '4\tbold\tbold\tADJ\tJJ\tDegree=Pos\t2\tparataxis\t_\t_',
  '5\tnow\t_\tADV\t_\t_\t_\t_\t_\t_',
  '',
  // A word with no head under an arc: projective, since no arcs cross.
  '# sent_id = s6',
  '# text = big uh dog',
  '1\tbig\tbig\tADJ\tJJ\tDegree=Pos\t3\tamod\t_\t_',
  '2\tuh\tuh\tINTJ\tUH\t_\t_\t_\t_\t_',
  '3\tdog\tdog\tNOUN\tNN\tNumber=Sing\t0\troot\t_\t_',
].join('\n');

const SEEDS = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
];
const PATTERNS_PER_SEED = 60;
const ANCHOR_PATTERNS_PER_SEED = 30;
const TREES_PER_SEED = 12;

function chosenSeeds() {
  const given = process.env.GREW_AGREE_SEEDS;
  if (!given) return SEEDS;
  return given.split(',').flatMap((part) => {
    const [from, to = from] = part.split('-').map(Number);
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  });
}

let client;

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  // A fresh database has no planner statistics, and a query that takes 20 ms
  // with them can take 30 s without. Deleting a project gathers them, in the
  // background and before its rows go.
  await withProject(await loadConllu(client, CONLLU, name('warm-up')), () => {});
  await new Promise((done) => setTimeout(done, 4000));
});

const name = (what) => `Grew agreement ${what} ${Date.now()}`;

async function withProject(bank, body) {
  try {
    return await body(bank);
  } finally {
    await client.projects.delete(bank.projectId);
  }
}

async function agree(what, { patternsPerSeed, treeOf, patternOf, least }) {
  const seeds = chosenSeeds();
  test.setTimeout((3 + seeds.length) * 60 * 1000);
  const only = process.env.GREW_AGREE_PATTERN;
  const numbers = only ? [Number(only)] : Array.from({ length: patternsPerSeed }, (_, i) => i + 1);
  const counts = { patterns: 0, pairs: 0, matching: 0 };
  const outcomes = {};
  const problems = [];
  for (const seed of seeds) {
    const r = random(seed);
    const trees = Array.from({ length: TREES_PER_SEED }, () => treeOf(r));
    await withProject(await loadBank(client, trees, name(`${what} seed ${seed}`)), async (bank) => {
      for (const number of numbers) {
        const pattern = patternOf(random(seed, number));
        const text = patternText(pattern);
        const result = await comparePattern(client, bank, text, pattern);
        counts.patterns += 1;
        counts.pairs += trees.length;
        if (result.rule?.size) counts.matching += 1;
        outcomes[result.outcome] = (outcomes[result.outcome] || 0) + 1;
        if (result.failed) console.log(`unanswered, seed ${seed} pattern ${number}: ${text}`);
        if (result.problems.length) problems.push({ seed, number, pattern, trees, text, result });
      }
    });
  }
  console.log(`grew agreement, ${what}: ${JSON.stringify({ ...counts, outcomes })}`);
  const told = [];
  for (const { seed, number, pattern, trees, text, result } of problems.slice(0, 5)) {
    const small = await shrink(client, pattern, trees);
    told.push(
      [
        `seed ${seed}, pattern ${number}: ${text}`,
        ...result.problems.map((p) => `=> ${p}`),
        small ? `The smallest case found:\n${shownCase(small)}` : 'Only over several sentences.',
      ].join('\n'),
    );
  }
  expect(problems.length, told.join('\n\n')).toBe(0);
  if (only) return;
  // The patterns must be ones that match, and nearly all have to be answered.
  expect(counts.matching / counts.patterns).toBeGreaterThan(least);
  expect((outcomes.unanswered || 0) / counts.patterns).toBeLessThan(0.01);
}

test('random patterns over random trees match the same in a search, in a rule and in a plain reading', () =>
  agree('random', {
    patternsPerSeed: PATTERNS_PER_SEED,
    treeOf: (r) => randomTree(r),
    patternOf: randomPattern,
    least: 0.35,
  }));

// Most trees here hang from the root anchor by an obj, a det and so on, which
// is where the documents a rewrite reads need more than the search's own query.
test('random patterns over trees whose roots have any label match the same', () =>
  agree('any root', {
    patternsPerSeed: ANCHOR_PATTERNS_PER_SEED,
    treeOf: (r) => randomTree(r, 0.6),
    patternOf: randomAnchorPattern,
    least: 0.25,
  }));

test('the patterns of the shared list match the same in a search and in a rule', async () => {
  test.setTimeout(10 * 60 * 1000);
  const outcomes = {};
  const problems = [];
  let matching = 0;
  await withProject(await loadConllu(client, CONLLU, name('list')), async (bank) => {
    expect(bank.sentences).toHaveLength(6);
    for (const pattern of PATTERNS) {
      let result;
      try {
        result = await comparePattern(client, bank, pattern);
      } catch (e) {
        // Both sides read what one parser gives them, so what it refuses there
        // is nothing to compare.
        if (!(e instanceof GrewParseError || e instanceof GrewUnsupportedError)) throw e;
        result = { problems: [], outcome: 'refused by the parser' };
      }
      outcomes[result.outcome] = (outcomes[result.outcome] || 0) + 1;
      if (result.rule?.size) matching += 1;
      problems.push(...result.problems.map((p) => `${pattern}: ${p}`));
    }
  });
  console.log(`grew agreement, shared list: ${JSON.stringify({ matching, outcomes })}`);
  expect(problems).toEqual([]);
  // The treebank must exercise the list: most patterns are compared, and
  // many match a sentence here.
  expect(outcomes['same matches']).toBeGreaterThan(200);
  expect(matching).toBeGreaterThan(100);
  expect(outcomes.unanswered).toBeUndefined();
});

for (const { why, pattern, conllu, matches, refused, known, search, rule } of CASES) {
  test(`a settled case: ${why}`, async () => {
    const result = await withProject(await loadConllu(client, conllu, name('case')), (bank) =>
      comparePattern(client, bank, pattern),
    );
    expect(result.problems).toEqual([]);
    if (refused) {
      expect(result).toMatchObject({ outcome: 'refused by both', refused });
      return;
    }
    const keys = (set) => [...set].map((k) => k.replace('sentence 1: ', '')).sort();
    expect(result.outcome).toBe(known ? KNOWN_DIFFERENCES[known] : 'same matches');
    expect(keys(result.search)).toEqual(search ?? matches);
    expect(keys(result.rule)).toEqual(rule ?? matches);
  });
}

// An import keeps a word with no head, so the UD tree invariant cannot answer
// `is_tree` or `is_not_tree`: the parser refuses both.
test('a pattern with is_tree or is_not_tree is refused', () => {
  const flagged = PATTERNS.filter((p) => /\bis_(not_)?tree\b/.test(p));
  expect(flagged.length).toBeGreaterThan(4);
  for (const pattern of flagged) {
    expect(() => parse(pattern), pattern).toThrow(GrewUnsupportedError);
  }
});
