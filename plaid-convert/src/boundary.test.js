import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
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

// The other way: the package depends on nothing else in the repository (the
// owner's decision 2). Every module under src/, tests too, imports only the
// package's own files and the outside packages it may use: fflate, saxes
// (with xmlchars) and intl-messageformat, and in a test vitest and Node's.
const SRC = join(REPO, 'plaid-convert/src');
const PACKAGE = join(REPO, 'plaid-convert');
const OUTSIDE_PACKAGES = new Set(['fflate', 'saxes', 'xmlchars', 'intl-messageformat']);
const TEST_PACKAGES = new Set(['vitest']);
// LIFT's writer stays in the app unedited (the brief), and the package
// reaches it through a re-export at the path it would have had.
const ALLOWED = new Set(['igt/export/lift.js | ../../../../plaid-igt/src/export/lift.js']);

/** Every module a file names: imports, re-exports, `import()` and vi.mock. */
const namedModules = (code) => {
  const out = [];
  const re =
    /(?:^|\n)\s*(?:import|export)\s[^;'"`]*?\sfrom\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]|\b(?:import|vi\.mock|vi\.doMock|vi\.importActual)\(\s*['"]([^'"]+)['"]/g;
  for (const m of code.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
};

const packageName = (spec) =>
  spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];

const leaves = (file, spec) => {
  if (spec.startsWith('.')) {
    const target = resolve(dirname(file), spec.split('?')[0]);
    return !target.startsWith(`${PACKAGE}/`);
  }
  if (spec.startsWith('node:')) return !/\.test\.js$/.test(file);
  const name = packageName(spec);
  if (OUTSIDE_PACKAGES.has(name)) return false;
  return !(TEST_PACKAGES.has(name) && /\.test\.js$/.test(file));
};

describe('the package', () => {
  it('imports nothing outside itself but fflate, saxes, xmlchars and intl-messageformat', () => {
    const found = [];
    for (const f of readdirSync(SRC, { recursive: true })) {
      if (!/\.(js|mjs)$/.test(f)) continue;
      const file = join(SRC, f);
      for (const spec of namedModules(readFileSync(file, 'utf8'))) {
        const at = `${relative(SRC, file)} | ${spec}`;
        if (leaves(file, spec) && !ALLOWED.has(at)) found.push(at);
      }
    }
    expect(found).toEqual([]);
  });

  it('finds what leaves it', () => {
    const at = join(SRC, 'igt/export/x.js');
    expect(leaves(at, '../../../../plaid-igt/src/domain/x.js')).toBe(true);
    expect(leaves(at, '@ui/lib/i18n.js')).toBe(true);
    expect(leaves(at, '@larc-iu/plaid-client')).toBe(true);
    expect(leaves(at, 'i18next')).toBe(true);
    expect(leaves(at, 'node:fs')).toBe(true);
    expect(leaves(at, '../domain/y.js')).toBe(false);
    expect(leaves(at, 'fflate')).toBe(false);
    expect(leaves(join(SRC, 'x.test.js'), '../test/fixtures.js')).toBe(false);
    expect(leaves(join(SRC, 'x.test.js'), 'vitest')).toBe(false);
    expect(namedModules("import a from './a.js';\nexport * from 'b';\nvi.mock('c');")).toEqual([
      './a.js',
      'b',
      'c',
    ]);
  });
});
