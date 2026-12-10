import { execFile } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';

// The converter's builds carry the package's own readers and writers and
// what they import, and nothing of the app's screens. React, react-dom and
// sonner are for screens, and a component file is a screen. Each would add
// weight and, in a page, code that touches the document (sonner inserts its
// styles when it loads). The server entry, which runs the app's own code, is
// not built (vite.config.js).

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const forbidden = (id) =>
  /\/node_modules\/(react|react-dom|sonner|scheduler)\//.test(`/${id}`) ||
  /\.jsx$/.test(id) ||
  /\/components\//.test(id);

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
    expect(Object.keys(builds[mode].modules).filter(forbidden)).toEqual([]);
  });

  it('holds what the converter needs, and none of the app’s runs', () => {
    const { modules } = builds[mode];
    for (const id of [
      'plaid-convert/src/ui/lib/filename.js',
      'plaid-convert/src/planReads.js',
      'plaid-convert/src/igt/export/lift.js',
    ]) {
      expect(modules, id).toHaveProperty([id]);
    }
    for (const id of [
      'plaid-igt/src/export/runExport.js',
      'plaid-igt/src/import/runProjectImport.js',
      'plaid-ui/src/lib/i18n.js',
    ]) {
      expect(modules, id).not.toHaveProperty([id]);
    }
    expect(
      Object.values(builds[mode].chunks)
        .map((c) => c.entry)
        .filter(Boolean)
        .sort(),
    ).toEqual(
      mode === 'node'
        ? ['plaid-convert']
        : ['plaid-convert', 'plaid-convert-in-worker', 'plaid-convert-worker'],
    );
  });

  // The main entry and every chunk it loads hold the package's own code and
  // the outside packages it may use, nothing else of the repository
  // (src/boundary.test.js reads the same of the source).
  it('loads, from the main entry, nothing outside plaid-convert/ but its packages', () => {
    const outside = loaded(mode, 'plaid-convert').filter(
      (id) =>
        !id.startsWith('plaid-convert/') &&
        !/\/node_modules\/(fflate|saxes|xmlchars|intl-messageformat|@formatjs\/[^/]+|tslib)\//.test(
          `/${id}`,
        ) &&
        !id.startsWith('\0'),
    );
    expect(outside).toEqual([]);
  });
});

/** Every module the chunks an entry loads hold, statically or not. */
function loaded(mode, entry) {
  const { chunks } = builds[mode];
  const seen = new Set();
  const queue = Object.keys(chunks).filter((f) => chunks[f].entry === entry);
  expect(queue, entry).toHaveLength(1);
  while (queue.length) {
    const f = queue.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    // Node's own modules (`module`) are not chunks.
    queue.push(...chunks[f].imports.filter((i) => chunks[i]));
  }
  return [...seen].flatMap((f) => chunks[f].modules);
}

it('takes the browser build of fflate in the browser and the Node build in Node', () => {
  const fflate = (mode) =>
    Object.keys(builds[mode].modules).filter((id) => id.includes('/node_modules/fflate/'));
  expect(fflate('node')).toEqual(['plaid-igt/node_modules/fflate/esm/index.mjs']);
  expect(fflate('browser')).toEqual(['plaid-igt/node_modules/fflate/esm/browser.js']);
});
