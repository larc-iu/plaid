import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { repoRoot, sourceFiles, withMoved } from '../test/apps.js';
import { escapeJsRegex } from './jsRegex.js';

describe('escapeJsRegex', () => {
  it('makes a pattern that matches the text itself', () => {
    const text = 'a.b*c+d?e^f$g{h}i(j)k|l[m]n\\o';
    expect(new RegExp(`^${escapeJsRegex(text)}$`).test(text)).toBe(true);
    expect(new RegExp(escapeJsRegex('a.b')).test('axb')).toBe(false);
  });
});

// One escaper per language: a second copy of this one-liner in the apps that
// share plaid-ui drifts from it. The Markdown escaper replaces with the same
// `'\\$&'` and is the one Markdown escaper.
const ROOT = repoRoot();
const SCANNED = withMoved(['plaid-ui/src', 'plaid-igt/src', 'plaid-umr/src']);
const ALLOWED = new Set([
  'plaid-convert/src/ui/lib/jsRegex.js',
  'plaid-ui/src/components/assistant/citations.js',
]);

describe('one JavaScript regex escaper', () => {
  it('has no copy beside jsRegex.js', () => {
    const copies = SCANNED.flatMap((dir) => sourceFiles(join(ROOT, dir)))
      .map((path) => relative(ROOT, path))
      .filter((path) => !ALLOWED.has(path))
      .filter((path) => readFileSync(join(ROOT, path), 'utf8').includes("'\\\\$&'"));
    expect(copies).toEqual([]);
  });
});
