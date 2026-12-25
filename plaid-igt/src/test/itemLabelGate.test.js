import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot, sourceFiles, withMoved } from '@ui/test/apps.js';

// An entry's name as text ("kwatha 1.2") is written by itemLabel in
// domain/vocabDictionary.js and nowhere else, so a change to how a numbered
// entry is written lands everywhere at once (beta review R4-5-5). The app's
// code only, the part in plaid-convert included: src/test holds oracles that
// work the answer out on their own.

const ROOT = repoRoot();
const TREES = withMoved(['plaid-igt/src']).map((t) => path.join(ROOT, t));
const OWNERS = TREES.map((t) => path.join(t, 'domain', 'vocabDictionary.js'));
const TESTS = path.join(TREES[0], 'test');

// `${x.form} ${n}`, a form and a number joined by hand.
const BY_HAND = /`\$\{[\w.?]*\bform\} \$\{/;

describe('entry names', () => {
  it('are joined from form and number only by itemLabel', () => {
    // The owner itself is read, not only its re-export.
    expect(OWNERS.some((f) => BY_HAND.test(fs.readFileSync(f, 'utf8')))).toBe(true);
    const found = TREES.flatMap((dir) => sourceFiles(dir, { skip: [TESTS] }))
      .filter((f) => !OWNERS.includes(f))
      .flatMap((f) =>
        fs
          .readFileSync(f, 'utf8')
          .split('\n')
          .flatMap((line, i) => (BY_HAND.test(line) ? [`${path.relative(ROOT, f)}:${i + 1}`] : [])),
      );
    expect(found).toEqual([]);
  });
});
