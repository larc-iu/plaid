import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The converter reads an import as the project it would make and stores
// nothing. Reached from an app's own code by accident, it would seem to take
// a person's work and keep none of it. So no module an app ships imports the
// converter: only tests, e2e scripts and the apps' test configs do. What the
// apps share with it, the pure code moved here from them (src/client, src/ui,
// src/igt) and the translator it writes its messages through
// (src/messages.js), they import like any module of their own.
const SHARED = /^plaid-convert\/src\/(client\/|ui\/|igt\/|messages\.js)/;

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
    const converter = (line) =>
      [...line.matchAll(/plaid-convert\S*/g)].some((m) => !SHARED.test(m[0]));
    expect(out.split('\n').filter(Boolean).filter(converter)).toEqual([]);
  });
});
