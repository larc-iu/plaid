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
// src/igt) and the messages it writes as data (src/messages.js), they
// import like any module of their own.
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
// owner's decision 2). Every module under src/, tests too, imports only
// src/'s own files, the test helpers in TEST_HELPERS (which are held to the
// same rule), and the outside packages it may use: fflate, saxes (with
// xmlchars) and intl-messageformat, and in a test vitest and Node's. Not the
// converter's tool/, and no other file of test/. An import whose path is
// worked out at run time (a template literal) or a module found through
// `import.meta.url` cannot be read, and fails too.
const SRC = join(REPO, 'plaid-convert/src');
const TEST = join(REPO, 'plaid-convert/test');
const OUTSIDE_PACKAGES = new Set(['fflate', 'saxes', 'xmlchars', 'intl-messageformat']);
const TEST_PACKAGES = new Set(['vitest']);
// The fixtures, lists and readers the package's tests share, in test/.
const TEST_HELPERS = new Set(
  [
    'fixtures.js',
    'planScenarios.js',
    'validateScenarios.js',
    'losses.js',
    'detectorCounts.json',
    'english.js',
    'elanOutcomes.js',
    'flexBackup.js',
    'numberedEaf.js',
  ].map((f) => join(TEST, f)),
);
// Tests that read a file beside them by its path: the file, not a module.
const READS_BESIDE = new Set([
  'served/casefold.test.js',
  'igt/import/cldf/columnChoices.test.js',
  'igt/fidelity/lossReport.test.js',
  'boundary.test.js',
  'purity.test.js',
  'closure.test.js',
  // Runs order.js beside it in a child Node under other languages.
  'igt/view/order.test.js',
]);

/** Every module a file names: imports, re-exports, `import()` and vi.mock. */
const namedModules = (code) => {
  const out = [];
  const re =
    /(?:^|\n)\s*(?:import|export)\s[^;'"`]*?\sfrom\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]|\b(?:import|vi\.mock|vi\.doMock|vi\.importActual)\(\s*['"]([^'"]+)['"]/g;
  for (const m of code.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
};

/** What in a file names a module in a way that cannot be read. */
const unreadable = (code) => [
  ...[...code.matchAll(/\bimport\(\s*`[^`]*`/g)].map((m) => m[0]),
  ...[...code.matchAll(/import\.meta\.url/g)].map(() => 'import.meta.url'),
];

const packageName = (spec) =>
  spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];

const isTest = (file) => /\.test\.js$/.test(file) || file.startsWith(`${TEST}/`);

const leaves = (file, spec) => {
  if (spec.startsWith('.')) {
    const target = resolve(dirname(file), spec.split('?')[0]);
    if (target.startsWith(`${SRC}/`)) return false;
    return !(isTest(file) && TEST_HELPERS.has(target));
  }
  if (spec.startsWith('node:')) return !isTest(file);
  const name = packageName(spec);
  if (OUTSIDE_PACKAGES.has(name)) return false;
  return !(TEST_PACKAGES.has(name) && isTest(file));
};

describe('the package', () => {
  it('imports nothing outside src/ but its test helpers, fflate, saxes, xmlchars and intl-messageformat', () => {
    const found = [];
    const files = [
      ...readdirSync(SRC, { recursive: true }).map((f) => join(SRC, f)),
      ...[...TEST_HELPERS].filter((f) => f.endsWith('.js')),
    ];
    for (const file of files) {
      if (!/\.(js|mjs)$/.test(file)) continue;
      const code = readFileSync(file, 'utf8');
      const name = relative(SRC, file);
      for (const spec of namedModules(code)) {
        const at = `${name} | ${spec}`;
        if (leaves(file, spec)) found.push(at);
      }
      if (!READS_BESIDE.has(name)) {
        for (const what of unreadable(code)) found.push(`${name} | cannot be read: ${what}`);
      }
    }
    expect(found).toEqual([]);
  });

  it('finds what leaves it', () => {
    const at = join(SRC, 'igt/export/x.js');
    const test = join(SRC, 'x.test.js');
    expect(leaves(at, '../../../../plaid-igt/src/domain/x.js')).toBe(true);
    expect(leaves(at, '@ui/lib/i18n.js')).toBe(true);
    expect(leaves(at, '@larc-iu/plaid-client')).toBe(true);
    expect(leaves(at, 'i18next')).toBe(true);
    expect(leaves(at, 'node:fs')).toBe(true);
    expect(leaves(at, '../domain/y.js')).toBe(false);
    expect(leaves(at, 'fflate')).toBe(false);
    expect(leaves(test, '../test/fixtures.js')).toBe(false);
    expect(leaves(test, 'vitest')).toBe(false);
    // The converter's tool and test/'s other files are outside src/.
    expect(leaves(test, '../tool/shown.js')).toBe(true);
    expect(leaves(test, '../test/other.js')).toBe(true);
    expect(leaves(join(SRC, 'x.js'), '../test/fixtures.js')).toBe(true);
    expect(leaves(join(TEST, 'losses.js'), '../../plaid-igt/src/fidelity/catalog.js')).toBe(true);
    expect(namedModules("import a from './a.js';\nexport * from 'b';\nvi.mock('c');")).toEqual([
      './a.js',
      'b',
      'c',
    ]);
    expect(
      unreadable("const m = await import(`./${n}.js`);\nnew URL('./x.js', import.meta.url);"),
    ).toEqual(['import(`./${n}.js`', 'import.meta.url']);
  });
});

// What the apps import from the package, its client, ui and igt folders,
// reaches none of the converter's own modules but its messages
// (messages.js): an app that ships them ships no part of the converter.
const SHARED_DIRS = ['client', 'ui', 'igt'].map((d) => join(SRC, d));
const SHARED_TOP = new Set([join(SRC, 'messages.js')]);

/** The files under src/ that `roots` reach by relative import, tests left out. */
const reached = (roots) => {
  const seen = new Set();
  const queue = [...roots];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file) || !file.endsWith('.js')) continue;
    seen.add(file);
    for (const spec of namedModules(readFileSync(file, 'utf8'))) {
      if (!spec.startsWith('.')) continue;
      const target = resolve(dirname(file), spec.split('?')[0]);
      if (target.startsWith(`${SRC}/`)) queue.push(target);
    }
  }
  return seen;
};

describe("the apps' shared code", () => {
  it('reaches no module of the converter but messages.js', () => {
    const roots = SHARED_DIRS.flatMap((dir) =>
      readdirSync(dir, { recursive: true })
        .map((f) => join(dir, f))
        .filter((f) => /\.js$/.test(f) && !/\.test\.js$/.test(f)),
    );
    const converter = [...reached(roots)].filter(
      (f) => !SHARED_DIRS.some((d) => f.startsWith(`${d}/`)) && !SHARED_TOP.has(f),
    );
    expect(converter.map((f) => relative(SRC, f))).toEqual([]);
  });
});

// The package's main entry (tool/index.js, what `import
// '@larc-iu/plaid-convert'` gives) and the browser's worker entries stand
// alone: every module they reach, at any depth, is a file of plaid-convert/
// (src/ or tool/), and every package they import is one of the four above.
// No alias, no path out of the folder, no other package, nothing of Node's.
//
// The server entry, tool/server.js, is exempt by name: it runs Plaid IGT's
// own export and import runs through a client, so it reaches plaid-igt,
// plaid-ui and the client on purpose (its header says so). No module the
// main entry reaches may import it.
const CONVERT = join(REPO, 'plaid-convert');
const TOOL = join(CONVERT, 'tool');
const MAIN_ENTRIES = ['index.js', 'worker.js', 'inWorker.js'].map((f) => join(TOOL, f));
const SERVER_ENTRY = join(TOOL, 'server.js');
// inWorker.js finds the worker script beside it by `import.meta.url`: a file
// it starts, not one it imports, and walked here as an entry of its own.
const FINDS_WORKER = join(TOOL, 'inWorker.js');

/**
 * What the main entries reach that they may not, `file | spec | why`, with
 * `read` reading a file's code. Every module reached is walked.
 */
function entryFindings(roots, read) {
  const found = [];
  const seen = new Set();
  const queue = [...roots];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const code = read(file);
    const name = relative(CONVERT, file);
    for (const what of unreadable(code)) {
      if (!(file === FINDS_WORKER && what === 'import.meta.url')) {
        found.push(`${name} | ${what} | cannot be read`);
      }
    }
    for (const spec of namedModules(code)) {
      const at = `${name} | ${spec}`;
      if (spec.startsWith('.')) {
        const target = resolve(dirname(file), spec.split('?')[0]);
        if (target === SERVER_ENTRY) found.push(`${at} | the server entry`);
        else if (/\.test\.js$/.test(target) || target.startsWith(`${TEST}/`)) {
          found.push(`${at} | a test`);
        } else if (!target.startsWith(`${SRC}/`) && !target.startsWith(`${TOOL}/`)) {
          found.push(`${at} | outside plaid-convert`);
        } else queue.push(target);
      } else if (!OUTSIDE_PACKAGES.has(packageName(spec))) {
        found.push(`${at} | a package`);
      }
    }
  }
  return { found, seen };
}

describe('the main entry', () => {
  it('reaches nothing outside plaid-convert/ but fflate, saxes, xmlchars and intl-messageformat', () => {
    const { found, seen } = entryFindings(MAIN_ENTRIES, (f) => readFileSync(f, 'utf8'));
    expect(found).toEqual([]);
    // The walk reaches the package's code, not the entries alone.
    expect(seen.size).toBeGreaterThan(100);
    expect(seen.has(join(SRC, 'igt/export/lift.js'))).toBe(true);
  });

  it('finds each kind of import that leaves it', () => {
    const at = (p) => join(CONVERT, p);
    const files = {
      [at('tool/index.js')]: [
        "import './shown.js';",
        "import { x } from '../src/a.js';",
        "export { y } from './server.js';",
      ].join('\n'),
      [at('tool/shown.js')]: "import i18next from 'i18next';",
      [at('src/a.js')]: [
        "import { b } from '../../plaid-igt/src/b.js';",
        "import { c } from '@ui/lib/c.js';",
        "import { d } from '@larc-iu/plaid-client';",
        "import { e } from 'node:fs';",
        "import { f } from 'fflate';",
        "import { g } from '../test/fixtures.js';",
        'const h = await import(`./${n}.js`);',
      ].join('\n'),
    };
    const { found } = entryFindings([at('tool/index.js')], (f) => files[f] ?? '');
    expect(found.sort()).toEqual(
      [
        'tool/index.js | ./server.js | the server entry',
        'tool/shown.js | i18next | a package',
        'src/a.js | ../../plaid-igt/src/b.js | outside plaid-convert',
        'src/a.js | @ui/lib/c.js | a package',
        'src/a.js | @larc-iu/plaid-client | a package',
        'src/a.js | node:fs | a package',
        'src/a.js | ../test/fixtures.js | a test',
        'src/a.js | import(`./${n}.js` | cannot be read',
      ].sort(),
    );
  });
});
