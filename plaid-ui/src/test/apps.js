import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The apps in this repo, for the tests that judge all of them.
//
// Three tests used to carry a list like this each: the dead-export census, the
// mirrored-stylesheet check and the shared e2e drivers. plaid-umr was added to
// the repo and to none of them, so for two weeks its dead exports were nobody's
// finding, a plaid-ui export written for it alone would have been reported dead
// the moment igt's suite ran, and its canvas was outside the RTL guard. A
// fourth app would land the same way.

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * The repo root, found rather than counted: this package is reached through a
 * node_modules symlink, so how many levels up it sits depends on which app's
 * test run this is.
 */
export const repoRoot = () => {
  let dir = here;
  while (dir !== path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'plaid-igt', 'src'))) return dir;
    dir = path.dirname(dir);
  }
  throw new Error(`No repo root above ${here}`);
};

/**
 * The live apps: maintained, released, and held to every rule here. `dir` is
 * the package directory, `tag` the name the apps call each other by (the
 * assistant's `app`, a service's `extras.app`, an e2e driver's harness).
 */
export const APPS = [
  { tag: 'igt', dir: 'plaid-igt' },
  { tag: 'ud', dir: 'plaid-ud' },
  { tag: 'umr', dir: 'plaid-umr' },
];

/**
 * Where each tree's pure code went in plaid-convert (the package move,
 * 2026-12-09). A gate that scans a tree scans its moved code too, so a rule
 * about plaid-ui's, an app's or the client's source holds over the code that
 * left it for the package.
 */
export const MOVED = {
  'plaid-ui/src': 'plaid-convert/src/ui',
  'plaid-igt/src': 'plaid-convert/src/igt',
  'plaid-client-js/src': 'plaid-convert/src/client',
};

/** `trees`, each followed by where its moved code is. */
export const withMoved = (trees) => trees.flatMap((t) => (MOVED[t] ? [t, MOVED[t]] : [t]));

/** Every app tree of a given kind that exists, as repo-relative paths. */
export const appTrees = (...kinds) => {
  const repo = repoRoot();
  return APPS.flatMap(({ dir }) => kinds.map((k) => `${dir}/${k}`)).filter((tree) =>
    fs.existsSync(path.join(repo, tree)),
  );
};

/**
 * Every source file under `dir` (an absolute path), for a test that reads the
 * source: .js and .jsx, the tests left out. `ext` reads other kinds, `tests`
 * the tests too, and `skip` leaves out directories, by name or by full path. A
 * directory that is not there throws, so a tree that moved cannot leave a test
 * with nothing to read.
 */
export const sourceFiles = (dir, { ext = /\.jsx?$/, tests = false, skip = [] } = {}) => {
  const left = new Set(['node_modules', '__pycache__', ...skip]);
  const walk = (at) =>
    fs.readdirSync(at, { withFileTypes: true }).flatMap((e) => {
      const full = path.join(at, e.name);
      if (e.isDirectory()) return left.has(e.name) || left.has(full) ? [] : walk(full);
      if (!e.isFile() || !ext.test(e.name)) return [];
      return tests || !/\.(test|spec)\./.test(e.name) ? [full] : [];
    });
  return walk(dir);
};
