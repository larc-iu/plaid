import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { repoRoot, sourceFiles, withMoved } from '../test/apps.js';

// A reader takes the one spelling of a key its path gets (A8-1). The JS
// client camelCases every answer but a refusal's raw body and the opaque
// buckets, so a fallback from `wordsWritten` to `words_written`, or from
// `violationCount` to `['violation-count']`, never runs, and it would hide a
// path that skips the transform. These two shapes find such a fallback.
const ROOT = repoRoot();
const SCANNED = withMoved([
  'plaid-ui/src',
  'plaid-igt/src',
  'plaid-ud/src',
  'plaid-umr/src',
  'plaid-dict/src',
  'plaid-client-js/src',
]);
const FALLBACKS = [
  /\.([a-z]+)([A-Z][a-z]+)\w*\s*(\?\?|\|\|)\s*\S*\.\1_/,
  /\.([a-z]+)([A-Z][a-z]+)\w*\s*(\?\?|\|\|)\s*\S*\[['"]\1-/,
];

describe('a key read under one spelling', () => {
  it('has no fallback to another casing of it', () => {
    const found = SCANNED.flatMap((dir) => sourceFiles(join(ROOT, dir))).flatMap((path) =>
      readFileSync(path, 'utf8')
        .split('\n')
        .map((line, i) => [line, i])
        .filter(([line]) => FALLBACKS.some((re) => re.test(line)))
        .map(([, i]) => `${relative(ROOT, path)}:${i + 1}`),
    );
    expect(found).toEqual([]);
  });
});
