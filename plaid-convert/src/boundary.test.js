import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The converter reads an import as the project it would make and stores
// nothing. Reached from an app's own code by accident, it would seem to take
// a person's work and keep none of it. So no module an app ships imports this
// package: only tests, e2e scripts and the apps' test configs do.

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..');

describe('no app ships the converter', () => {
  it('is imported by no module an app or plaid-ui builds into a page', () => {
    let out = '';
    try {
      out = execFileSync(
        'git',
        [
          '-C',
          REPO,
          'grep',
          // Files not yet added too, so a local run sees a new file's import.
          '--untracked',
          '-n',
          '-E',
          'plaid-convert',
          '--',
          'plaid-igt/src',
          'plaid-ud/src',
          'plaid-umr/src',
          'plaid-dict/src',
          'plaid-ui/src',
          ':!*.test.*',
          ':!**/test/**',
        ],
        { encoding: 'utf8' },
      );
    } catch (e) {
      if (e.status !== 1) throw e;
    }
    expect(out.split('\n').filter(Boolean)).toEqual([]);
  });
});
