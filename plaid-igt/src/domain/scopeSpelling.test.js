import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { repoRoot, sourceFiles, withMoved } from '@ui/test/apps.js';

// A field's scope is Word, Morpheme or Sentence. Nothing writes 'Token', and
// a reader that took it for Word made a layer holding it a word field to the
// grid and the exports and no field at all to the rules, the tagsets and the
// assistant (A9-3). No reader names it.
const ROOT = repoRoot();
const SCANNED = withMoved([
  'plaid-igt/src',
  'plaid-umr/src',
  'plaid-client-py/src/plaid_client/workflows',
]);
const TOKEN_SCOPE = /(scope|declared).{0,40}['"][Tt]oken['"]|'Token'.{0,20}'Word'/;

describe("the 'Token' scope", () => {
  it('is read nowhere', () => {
    const readers = SCANNED.flatMap((dir) => sourceFiles(join(ROOT, dir), { ext: /\.(jsx?|py)$/ }))
      .filter((path) =>
        readFileSync(path, 'utf8')
          .split('\n')
          .some((l) => TOKEN_SCOPE.test(l)),
      )
      .map((path) => relative(ROOT, path));
    expect(readers).toEqual([]);
  });
});
