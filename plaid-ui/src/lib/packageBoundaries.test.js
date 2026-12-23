import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot, withMoved } from '../test/apps.js';

// Three things a file in this package must not know, each of which has already
// cost something:
//
//  - `@ui`, the apps' alias for this package. Resolving a package file through
//    it puts that module under node_modules, where Vite pre-bundles it, and the
//    same module then exists twice: `configureUi` wrote to one copy while the
//    hooks read the other, and compose codes went dead in every field.
//  - an app's ROUTES. plaid-igt opens a document at /projects/:p/documents/:d
//    and plaid-ud at the same path plus /annotate, so a default here sends half
//    the readers of a shared screen to a page that is not theirs.
//  - an app's NAME on screen. The package is what the apps have in common.
//
// Comments are exempt: naming the thing is how they explain it.

const root = repoRoot();
// The package, and its pure code in plaid-convert/src/ui.
const trees = withMoved(['plaid-ui/src']).map((t) => path.join(root, t));

// Every app URL in one place, by design: this is where an app reaches its
// sibling, which is the one thing the package does know about them.
const SIBLING_APPS = path.join(trees[0], 'domain', 'siblingApps.js');

// What the apps load: not the tests, nor the helpers only tests import (src/test),
// whose fake screens sit at app routes as the tests' own do.
const TEST_HELPERS = path.join(trees[0], 'test');

const sources = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return full === TEST_HELPERS ? [] : sources(full);
    return e.isFile() && /\.jsx?$/.test(e.name) && !/\.test\.jsx?$/.test(e.name) ? [full] : [];
  });

// A line of code, or a line of prose about it.
const isComment = (line) => /^\s*(\/\/|\/?\*)/.test(line);

// A module specifier is a path inside this package, not a route in an app:
// `../assistant/PlaidMarks.jsx` is a sibling directory that happens to be
// spelled like one of the segments below.
const isSpecifier = (line) => /^\s*(import\b|export\b.*\bfrom\b|\}\s*from\b)/.test(line);

const offenders = (pattern, { skip = [] } = {}) => {
  const found = [];
  for (const file of trees.flatMap(sources)) {
    if (skip.includes(file)) continue;
    fs.readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (isComment(line) || isSpecifier(line) || !pattern.test(line)) return;
        found.push(`${path.relative(root, file)}:${i + 1}`);
      });
  }
  return found;
};

describe('what a package file may not know', () => {
  it('does not import itself through the apps’ alias', () => {
    expect(offenders(/from\s+['"]@ui\//)).toEqual([]);
  });

  it('holds no app’s routes', () => {
    // Every segment either app routes on, matched ANYWHERE inside a string
    // rather than only at its start: half the paths a component builds are
    // interpolated (`${projectPath}/annotate`), and a pattern anchored to the
    // opening quote reads those as clean.
    const SEGMENTS = [
      'projects',
      'documents',
      'vocabularies',
      'profile',
      'admin',
      'login',
      'annotate',
      'edit',
      'settings',
      'assistant',
      'export',
      'import',
      'tokenize',
      'analyze',
      // The rest of what the three apps route on. The list stopped at
      // `analyze` while umr was being written, so its tabs were unguarded.
      'guidelines',
      'comments',
      'details',
      'compare',
      'validate',
      'activity',
      'configuration',
      'import-export',
      'search',
    ].join('|');
    const ROUTE = new RegExp(`['"\`][^'"\`]*/(${SEGMENTS})\\b`);
    expect(offenders(ROUTE, { skip: [SIBLING_APPS] })).toEqual([]);
  });

  it('names no app on screen', () => {
    // In a string, not in an identifier: `IGT_URL` is this package's own name
    // for a sibling's address, and that is what siblingApps.js is.
    const NAMED = /['"`][^'"`]*\b(Plaid IGT|Plaid UD|Plaid UMR|interlinear|treebank)\b/i;
    expect(offenders(NAMED, { skip: [SIBLING_APPS] })).toEqual([]);
  });
});
