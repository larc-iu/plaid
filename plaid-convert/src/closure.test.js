import { execFile } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';

// The converter's builds carry Plaid IGT's importers and exporters and what
// they import, and nothing of the app's screens. React, react-dom and sonner
// are for screens, and a component file is a screen. Each would add weight
// and, in a page, code that touches the document (sonner inserts its styles
// when it loads).

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// Plain modules that live under components/ beside the screens that use
// them, and that the importers and exporters run: the project setup, the
// search the LIFT examples come from, the words of a refused value. None of
// them imports React.
const PLAIN_UNDER_COMPONENTS = new Set([
  'plaid-igt/src/components/projects/setup/executeSetup.js',
  'plaid-igt/src/components/projects/search/searchRunner.js',
  'plaid-igt/src/components/projects/search/searchQueries.js',
  'plaid-igt/src/components/projects/search/hitsCsv.js',
  'plaid-igt/src/components/projects/settings/refusedValues.js',
]);

// The ELAN review's hook, which importers.js reads fieldTierEntries from
// until its session moves out of the hook (phase 3), brings React and,
// through readyRecordings and the app's toasts, sonner. What it brings is
// allowed while it is there, and nothing else. Once it has gone this list
// must go too: the test fails while it is left behind.
const ELAN_HOOK = 'plaid-igt/src/components/projects/elan/useElanBatch.js';
const WHILE_THE_ELAN_HOOK_IS_IN = new Set([ELAN_HOOK]);
const REACT = 'plaid-igt/node_modules/react/index.js';
// The only modules that may import React while the hook is in.
const REACT_IMPORTERS_WHILE_THE_ELAN_HOOK_IS_IN = [
  ELAN_HOOK,
  /^plaid-igt\/node_modules\/react-dom\//,
  'plaid-igt/node_modules/sonner/dist/index.mjs',
];

const forbidden = (id) =>
  /\/node_modules\/(react|react-dom|sonner|scheduler)\//.test(`/${id}`) ||
  /\.jsx$/.test(id) ||
  (/\/components\//.test(id) && !PLAIN_UNDER_COMPONENTS.has(id));

let builds;
beforeAll(async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [join(ROOT, 'test/closure.mjs'), 'node', 'browser'],
    { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 },
  );
  builds = JSON.parse(stdout);
}, 240_000);

describe.each(['node', 'browser'])('the %s build', (mode) => {
  it('holds no React, react-dom, sonner or screen', () => {
    const { modules } = builds[mode];
    const hookIn = ELAN_HOOK in modules;
    const found = Object.keys(modules).filter(forbidden);
    if (!hookIn) {
      expect(found).toEqual([]);
      return;
    }
    // While the hook is in: what it brings and nothing else.
    expect(
      found.filter(
        (id) =>
          !WHILE_THE_ELAN_HOOK_IS_IN.has(id) &&
          !/node_modules\/(react|react-dom|sonner)\//.test(id),
      ),
    ).toEqual([]);
    expect(modules[ELAN_HOOK]).toEqual(['plaid-convert/src/importers.js']);
    const allowed = (i) =>
      REACT_IMPORTERS_WHILE_THE_ELAN_HOOK_IS_IN.some((a) =>
        a instanceof RegExp ? a.test(i) : a === i,
      );
    expect((modules[REACT] ?? []).filter((i) => !allowed(i))).toEqual([]);
  });

  it('still needs the allowance for the ELAN review hook, or it is removed', () => {
    // The hook gone (phase 3): delete WHILE_THE_ELAN_HOOK_IS_IN and the
    // REACT_IMPORTERS list above, so that React anywhere fails.
    expect(ELAN_HOOK in builds[mode].modules).toBe(true);
  });

  it('holds what the converter needs', () => {
    const { modules } = builds[mode];
    for (const id of [
      'plaid-igt/src/export/runExport.js',
      'plaid-igt/src/import/runProjectImport.js',
      'plaid-ui/src/lib/i18n.js',
      'plaid-ui/src/lib/filename.js',
      'plaid-convert/src/core/memCore.js',
    ]) {
      expect(modules, id).toHaveProperty([id]);
    }
    // React's half of the language layer stays out.
    expect(modules).not.toHaveProperty(['plaid-ui/src/lib/i18nMarkup.js']);
  });
});

it('takes the browser build of fflate in the browser and the Node build in Node', () => {
  const fflate = (mode) =>
    Object.keys(builds[mode].modules).filter((id) => id.includes('/node_modules/fflate/'));
  expect(fflate('node')).toEqual(['plaid-igt/node_modules/fflate/esm/index.mjs']);
  expect(fflate('browser')).toEqual(['plaid-igt/node_modules/fflate/esm/browser.js']);
});
