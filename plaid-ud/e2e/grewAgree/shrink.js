// The smallest pattern and tree that still show a disagreement, found by leaving
// out one clause, feature test or word at a time for as long as it stays.

import { patternText, smallerPatterns, treeConllu, withoutWord } from './generate.js';
import { comparePattern, loadBank } from './compare.js';

// Each step asks the core, so a stubborn case stops here and is printed as
// small as it got.
const MAX_STEPS = 250;

export async function shrink(client, pattern, trees) {
  let steps = 0;
  // Runs `body` with a bank of its own.
  const withBank = async (list, body) => {
    const bank = await loadBank(client, list, `Grew agreement, shrinking ${(steps += 1)}`);
    try {
      return await body(bank);
    } finally {
      await client.projects.delete(bank.projectId);
    }
  };
  const problemsOf = async (bank, q) => {
    steps += 1;
    return (await comparePattern(client, bank, patternText(q), q)).problems;
  };

  let best = null;
  for (const tree of trees) {
    const problems = await withBank([tree], (bank) => problemsOf(bank, pattern));
    if (problems.length) {
      best = { pattern, tree, problems };
      break;
    }
  }
  if (!best) return null; // the disagreement needs several sentences

  const smallerPattern = () =>
    withBank([best.tree], async (bank) => {
      let found = false;
      for (let again = true; again; ) {
        again = false;
        for (const q of smallerPatterns(best.pattern)) {
          if (steps > MAX_STEPS) return found;
          const problems = await problemsOf(bank, q);
          if (!problems.length) continue;
          best = { ...best, pattern: q, problems };
          again = true;
          found = true;
          break;
        }
      }
      return found;
    });
  const smallerTree = async () => {
    for (let i = best.tree.words.length; i > 0 && best.tree.words.length > 1; i -= 1) {
      if (steps > MAX_STEPS) return false;
      const tree = withoutWord(best.tree, i);
      const problems = await withBank([tree], (bank) => problemsOf(bank, best.pattern));
      if (!problems.length) continue;
      best = { ...best, tree, problems };
      return true;
    }
    return false;
  };
  await smallerPattern();
  while (await smallerTree()) await smallerPattern();
  return best;
}

export const shownCase = ({ pattern, tree, problems }) =>
  [patternText(pattern), treeConllu(tree, 's1').trimEnd(), ...problems.map((p) => `=> ${p}`)].join(
    '\n',
  );
